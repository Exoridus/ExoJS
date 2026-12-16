#include "exo/runtime/runtime.hpp"
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <fstream>
#include <future>
#include <iostream>
#include <numeric>

using namespace exo::runtime;
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;

namespace {
template<class Fn> double elapsed(Fn fn) {
    const auto start = Clock::now(); fn();
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}
nlohmann::json distribution(std::vector<double> samples) {
    const auto raw = samples;
    std::sort(samples.begin(), samples.end());
    const auto percentile = [&](double p) {
        const auto rank = static_cast<std::size_t>(std::ceil(p * static_cast<double>(samples.size())));
        return samples[std::min(samples.size() - 1, rank == 0 ? 0 : rank - 1)];
    };
    return {{"samplesMs", raw}, {"sampleCount", samples.size()}, {"percentileMethod", "nearest-rank"},
        {"medianMs", percentile(0.5)}, {"p95Ms", percentile(0.95)}, {"p99Ms", percentile(0.99)}};
}
}

int main(int argc, char** argv) {
    const auto directory = fs::temp_directory_path() / ("exo-io-bench-" + std::to_string(Clock::now().time_since_epoch().count()));
    try {
        const std::string source = argc > 1 ? argv[1] : "unrecorded";
        fs::create_directories(directory / "game");
        std::ofstream(directory / "game/index.html") << "<!doctype html>";
        std::vector<std::byte> chunk(1024 * 1024);
        for (std::size_t i = 0; i < chunk.size(); ++i) chunk[i] = static_cast<std::byte>((i * 13 + 19) & 255);
        {
            std::ofstream file(directory / "game/workload.bin", std::ios::binary);
            for (int i = 0; i < 64; ++i) file.write(reinterpret_cast<const char*>(chunk.data()), static_cast<std::streamsize>(chunk.size()));
        }
        nlohmann::json report;
        {
            FileRoot root(directory / "game");
            auto file = root.open("workload.bin");
            auto manifest = parse_manifest(R"({"formatVersion":1,"id":"com.example.iobench","name":"Native I/O benchmark","version":"1"})");
            ResourceService service({manifest, directory, directory / "data", {}});
            std::uint64_t checksum = 0;
            std::vector<double> sequential;
            for (int repeat = 0; repeat < 7; ++repeat) sequential.push_back(elapsed([&] {
                for (std::uint64_t offset = 0; offset < file->size(); offset += chunk.size()) {
                    if (file->read_at(offset, chunk) != chunk.size()) throw std::runtime_error("Short sequential read");
                    checksum += std::to_integer<unsigned>(chunk[0]);
                }
            }));
            std::vector<double> random;
            std::vector<std::byte> small(4096);
            std::uint64_t seed = 0x12345678;
            for (int i = 0; i < 1000; ++i) {
                seed = seed * 6364136223846793005ull + 1442695040888963407ull;
                const auto offset = ((seed >> 32) % (file->size() / small.size())) * small.size();
                random.push_back(elapsed([&] {
                    if (file->read_at(offset, small) != small.size()) throw std::runtime_error("Short random read");
                    checksum += std::to_integer<unsigned>(small[0]);
                }));
            }
            std::vector<double> resource;
            for (int i = 0; i < 1000; ++i) resource.push_back(elapsed([&] {
                Request request{"GET", std::string(application_origin) + "/__exo/fs/content/workload.bin", {{"Range", "bytes=65536-69631"}}, {}};
                auto result = service.serve(request);
                if (result.status != 206 || result.file->read_at(result.offset, small) != small.size()) throw std::runtime_error("Resource range failure");
                checksum += std::to_integer<unsigned>(small[0]);
            }));
            const auto concurrent = elapsed([&] {
                std::vector<std::future<std::uint64_t>> jobs;
                for (int worker = 0; worker < 8; ++worker) jobs.push_back(std::async(std::launch::async, [&, worker] {
                    std::vector<std::byte> buffer(65536);
                    std::uint64_t sum = 0;
                    for (int i = 0; i < 128; ++i) {
                        const auto offset = static_cast<std::uint64_t>((worker * 128 + i) % 1024) * buffer.size();
                        if (file->read_at(offset, buffer) != buffer.size()) throw std::runtime_error("Concurrent read failure");
                        sum += std::to_integer<unsigned>(buffer[0]);
                    }
                    return sum;
                }));
                for (auto& job : jobs) checksum += job.get();
            });
            report = {{"schemaVersion", 1}, {"sourceCommit", source}, {"kind", "native-core-io"},
                {"scope", "Warm OS-cache file and ResourceService costs; no browser IPC, GPU, physical disk or native Windows host conclusion"},
                {"fileBytes", file->size()}, {"chunkBytes", chunk.size()}, {"sequentialWarm", distribution(sequential)},
                {"random4KiBWarm", distribution(random)}, {"resource4KiBWarm", distribution(resource)},
                {"concurrent", {{"workers", 8}, {"bytes", 64 * 1024 * 1024}, {"wallMs", concurrent}}}, {"checksum", checksum}};
        }
        fs::remove_all(directory);
        std::cout << report.dump(2) << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        std::error_code ignored; fs::remove_all(directory, ignored);
        return 1;
    }
}
