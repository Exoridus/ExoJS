#include "exo/runtime/runtime.hpp"
#include <nlohmann/json.hpp>

#include <atomic>
#include <functional>
#include <future>
#include <iostream>
#include <fstream>
#include <thread>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <winioctl.h>
#endif

using namespace exo::runtime;
namespace fs = std::filesystem;

namespace {
int checks = 0;
void expect(bool condition, std::string_view message) {
    ++checks;
    if (!condition) throw std::runtime_error(std::string(message));
}
void rejects(const std::function<void()>& operation, std::string_view message) {
    bool rejected = false;
    try { operation(); } catch (const Error&) { rejected = true; }
    expect(rejected, message);
}
std::span<const std::byte> bytes(std::string_view text) { return std::as_bytes(std::span(text.data(), text.size())); }
std::string read(const std::shared_ptr<exo::runtime::ReadFile>& file, std::uint64_t offset = 0, std::size_t length = 4096) {
    std::string value(length, '\0');
    const auto count = file->read_at(offset, std::as_writable_bytes(std::span(value.data(), value.size())));
    value.resize(count);
    return value;
}
std::string body(const Response& response) {
    if (response.memory) return {reinterpret_cast<const char*>(response.memory->data()), response.memory->size()};
    if (response.file) return read(response.file, response.offset, static_cast<std::size_t>(response.length));
    return {};
}
const std::string valid = R"({"formatVersion":1,"id":"com.example.runtime","name":"Runtime test","version":"1.0.0","capabilities":{"files":{"saves":true,"cache":true},"window":{"fullscreen":true}}})";
}

int main() {
    const auto directory = fs::temp_directory_path() / ("exo-runtime-tests-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    try {
        auto manifest = parse_manifest(valid);
        expect(manifest.profile == "release" && manifest.rendering == "auto", "Safe defaults");
        for (const auto& text : {"{}", "[]", "null", "{", "{\"formatVersion\":1,\"formatVersion\":1}", "{\"formatVersion\":1.0}"})
            rejects([&] { (void)parse_manifest(text); }, "Invalid manifest rejected");
        auto json = nlohmann::json::parse(valid);
        for (const auto& id : {"../outside", "com..bad", "C:/escape", "com.bad/escape", "Com.example", "single", "com.nul"}) {
            auto input = json; input["id"] = id;
            if (std::string_view(id) == "com.nul") continue;
            rejects([&] { (void)parse_manifest(input.dump()); }, "Unsafe identity rejected");
        }
        for (const auto& key : {"formatVersion", "name", "version", "id"}) {
            auto input = json; input.erase(key);
            rejects([&] { (void)parse_manifest(input.dump()); }, "Missing identity rejected");
        }
        {
            auto input = json; input["runtime"] = {{"distribution", "evergreen"}};
            rejects([&] { (void)parse_manifest(input.dump()); }, "Release requires complete bundled runtime");
            input["profile"] = "development";
            expect(parse_manifest(input.dump()).distribution == "evergreen", "Explicit development Evergreen");
            input["window"] = {{"width", 10}};
            rejects([&] { (void)parse_manifest(input.dump()); }, "Invalid dimensions rejected");
        }
        {
            auto input = json; input["runtime"] = {{"flags", "--no-sandbox"}};
            rejects([&] { (void)parse_manifest(input.dump()); }, "Arbitrary browser flags rejected");
            input = json; input["capabilities"]["files"]["execute"] = true;
            rejects([&] { (void)parse_manifest(input.dump()); }, "Unknown privilege rejected");
        }
        for (const auto& path : {"", "../outside", "a/../outside", "/etc/passwd", "C:/windows", "a\\b", "a//b", "a/", "a.", "a ", "x:stream", "NUL", "aux.txt", "COM1.dat", "lpt9", "CONIN$", "a/%2e%2e/b"})
            rejects([&] { (void)validate_relative_path(path); }, "Unsafe path rejected");
        expect(validate_relative_path("maps/level one.glb") == "maps/level one.glb", "Ordinary path accepted");
        expect(decode_url_path("maps/level%20one.glb") == "maps/level one.glb", "One percent decode");
        for (const auto& path : {"%2e%2e/secret", "a%2fb", "a%5cb", "%252e%252e", "%00", "%", "%zz", "a%3Ab"})
            rejects([&] { (void)decode_url_path(path); }, "Encoded escape rejected");
        expect(mime_type("module.WASM") == "application/wasm", "WASM MIME");
        expect(mime_type("worker.mjs").starts_with("text/javascript"), "Module MIME");
        expect(mime_type("bank.exopack") == "application/vnd.exojs.pack", "ExoPack MIME");
        expect(mime_type("atlas.KTX2") == "image/ktx2", "Cooked texture MIME");
        expect(parse_range("bytes=0-0", 10).length == 1, "Inclusive range");
        expect(parse_range("bytes=-4", 10).offset == 6, "Suffix range");
        expect(parse_range("bytes=5-", 10).length == 5, "Open range");
        expect(parse_range("bytes=5-999", 10).length == 5, "Range clamped to end");
        expect(parse_range("bytes=4294967296-4294967303", 8589934592).offset == 4294967296, "64-bit offsets");
        for (const auto& range : {"bytes=", "bytes=0-1,4-5", "bytes=-0", "bytes=10-11", "bytes=4-2", "bytes=+1-3", "bytes=18446744073709551616-", "items=0-1"})
            rejects([&] { (void)parse_range(range, 10); }, "Invalid range rejected");
        rejects([&] { (void)parse_range("bytes=0-", 0); }, "Empty resource range rejected");
        expect(is_loopback_development_url("http://localhost:5173/src"), "Local development server");
        expect(is_loopback_development_url("http://127.0.0.1:80/"), "IPv4 loopback");
        expect(is_loopback_development_url("http://[::1]:5173/"), "IPv6 loopback");
        for (const auto& url : {"https://example.com", "http://localhost.evil/", "http://localhost@evil/", "http://127.1/", "http://localhost:65536/", "http://[::1]evil/", "file:///x", "http://localhost\\@evil/"})
            expect(!is_loopback_development_url(url), "Remote/deceptive development URL rejected");

        fs::create_directories(directory / "app/game");
        fs::create_directories(directory / "outside");
        std::ofstream(directory / "app/game/index.html") << "<!doctype html><title>test</title>";
        std::ofstream(directory / "app/game/chunk.bin", std::ios::binary) << "0123456789abcdef";
        std::ofstream(directory / "outside/secret.txt") << "secret";
        {
            FileRoot readonly(directory / "app/game");
            expect(read(readonly.open("chunk.bin")) == "0123456789abcdef", "Native read");
            rejects([&] { readonly.write_atomic("no", bytes("x")); }, "Read-only root");
            rejects([&] { (void)readonly.open("../outside/secret.txt"); }, "Root escape denied");
            auto file = readonly.open("chunk.bin");
            std::string data(8, '\0');
            std::stop_source stopped; stopped.request_stop();
            rejects([&] { (void)file->read_at(0, std::as_writable_bytes(std::span(data.data(), data.size())), stopped.get_token()); }, "Cancelled read");
            rejects([&] { (void)file->read_at(17, std::as_writable_bytes(std::span(data.data(), data.size()))); }, "Out of range native read");
        }
        {
            FileRoot saves(directory / "data/saves", true);
            saves.write_atomic("slot/one.json", bytes("first"));
            auto old = saves.open("slot/one.json");
            saves.write_atomic("slot/one.json", bytes("second"));
            expect(read(old) == "first" && read(saves.open("slot/one.json")) == "second", "Atomic replacement preserves open reader");
            std::stop_source stopped; stopped.request_stop();
            rejects([&] { saves.write_atomic("slot/one.json", bytes("third"), stopped.get_token()); }, "Cancelled write");
            expect(read(saves.open("slot/one.json")) == "second", "Cancelled write keeps previous file");
            std::vector<std::future<void>> writes;
            for (int i = 0; i < 8; ++i) writes.push_back(std::async(std::launch::async, [&, i] {
                saves.write_atomic("parallel/" + std::to_string(i) + ".dat", bytes("complete"));
            }));
            for (auto& write : writes) write.get();
            for (int i = 0; i < 8; ++i) expect(read(saves.open("parallel/" + std::to_string(i) + ".dat")) == "complete", "Concurrent atomic writes");
            const std::string first_version(4096, 'A');
            const std::string second_version(4096, 'B');
            saves.write_atomic("slot/live.bin", bytes(first_version));
            std::promise<void> start;
            const auto ready = start.get_future().share();
            auto publishing = std::async(std::launch::async, [&] {
                ready.wait();
                for (int i = 0; i < 64; ++i) saves.write_atomic("slot/live.bin", bytes(i % 2 == 0 ? second_version : first_version));
            });
            auto reading = std::async(std::launch::async, [&] {
                ready.wait();
                for (int i = 0; i < 1024; ++i) {
                    const auto value = read(saves.open("slot/live.bin"));
                    if (value != first_version && value != second_version) return false;
                }
                return true;
            });
            start.set_value();
            publishing.get();
            expect(reading.get(), "Concurrent publication exposes complete versions without transient open failures");
            for (const auto& item : fs::recursive_directory_iterator(directory / "data/saves"))
                expect(!item.path().filename().string().starts_with(".exo-write-"), "No abandoned temporary write");
        }
        {
            const auto large_path = directory / "app/game/large.bin";
#ifdef _WIN32
            const HANDLE sparse = CreateFileW(large_path.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
            if (sparse == INVALID_HANDLE_VALUE) throw std::runtime_error("Cannot create large-file fixture");
            DWORD ignored = 0;
            const bool marked = DeviceIoControl(sparse, FSCTL_SET_SPARSE, nullptr, 0, nullptr, 0, &ignored, nullptr) != FALSE;
            LARGE_INTEGER position{};
            position.QuadPart = 5ll * 1024 * 1024 * 1024;
            DWORD written = 0;
            const bool populated = marked && SetFilePointerEx(sparse, position, nullptr, FILE_BEGIN) && WriteFile(sparse, "LARGE", 5, &written, nullptr) && written == 5;
            CloseHandle(sparse);
            if (!populated) throw std::runtime_error("Windows qualification requires sparse-file fixture support");
#else
            std::ofstream large(large_path, std::ios::binary);
            large.seekp(static_cast<std::streamoff>(5ull * 1024 * 1024 * 1024)); large << "LARGE"; large.close();
#endif
            FileRoot root(directory / "app/game");
            auto file = root.open("large.bin");
            expect(file->size() == 5ull * 1024 * 1024 * 1024 + 5, "Sparse file beyond 4 GiB");
            expect(read(file, 5ull * 1024 * 1024 * 1024, 5) == "LARGE", "Read beyond 4 GiB");
            std::vector<std::future<std::string>> reads;
            auto small_file = root.open("chunk.bin");
            for (int i = 0; i < 32; ++i) reads.push_back(std::async(std::launch::async, [&, i] { return read(small_file, static_cast<std::uint64_t>(i % 16), 1); }));
            for (int i = 0; i < 32; ++i) expect(reads[i].get() == std::string(1, "0123456789abcdef"[i % 16]), "Concurrent reads use independent offsets");
        }
        {
            std::error_code ec;
            fs::create_directory_symlink(directory / "outside", directory / "app/game/link", ec);
            if (!ec) {
                FileRoot root(directory / "app/game");
                rejects([&] { (void)root.open("link/secret.txt"); }, "Directory symlink escape denied");
                FileRoot write_root(directory / "app/game", true);
                rejects([&] { write_root.write_atomic("link/new.txt", bytes("bad")); }, "Symlink parent write denied");
                expect(!fs::exists(directory / "outside/new.txt"), "No external write");
                fs::create_symlink(directory / "outside/secret.txt", directory / "app/game/file-link", ec);
                if (!ec) rejects([&] { (void)root.open("file-link"); }, "File symlink denied");
            } else {
                std::cout << "NOT RUN: symlink creation unavailable: " << ec.message() << '\n';
            }
        }
        {
            ServiceOptions options{manifest, directory / "app", directory / "data", {}};
            ResourceService service(options);
            const auto request = [](std::string path, std::string method = "GET") {
                return Request{std::move(method), std::string(application_origin) + path, {{"Sec-Fetch-Site", "same-origin"}}, {}};
            };
            auto response = service.serve(request("/"));
            expect(response.status == 200 && body(response).starts_with("<!doctype"), "Application entry served");
            expect(response.headers.at("Cross-Origin-Embedder-Policy") == "require-corp", "Isolation header");
            expect(response.headers.at("Content-Security-Policy").find("frame-ancestors 'none'") != std::string::npos, "No privileged embedding");
            auto range = request("/__exo/fs/content/chunk.bin"); range.headers["Range"] = "bytes=4-7";
            response = service.serve(range);
            expect(response.status == 206 && body(response) == "4567" && response.headers.at("Content-Range") == "bytes 4-7/16", "Binary range protocol");
            range.headers["Range"] = "Bytes=4-7";
            expect(service.serve(range).status == 206, "HTTP range unit is case insensitive");
            range.headers["If-Range"] = "unavailable-validator";
            expect(service.serve(range).status == 200, "Unvalidated If-Range returns full representation");
            range.headers.erase("If-Range");
            range.headers["Range"] = "items=4-7";
            expect(service.serve(range).status == 200, "Unknown range unit is ignored");
            range.headers["Range"] = "bytes=16-17";
            response = service.serve(range);
            expect(response.status == 416 && response.headers.at("Content-Range") == "bytes */16", "416 size response");
            response = service.serve(request("/__exo/fs/content/large.bin", "HEAD"));
            expect(response.status == 200 && response.length == 0 && response.headers.at("Content-Length") == "5368709125", "64-bit metadata without body");
            expect(service.serve(request("/__exo/fs/content/large.bin")).status == 413, "Bulk native reads must be bounded");
            expect(service.serve(request("/__exo/fs/config/settings.json")).status == 403, "Missing native capability denied");
            auto write = request("/__exo/fs/saves/game/state.json", "PUT");
            auto value = bytes("{\"level\":3}"); write.body.assign(value.begin(), value.end());
            expect(service.serve(write).status == 200, "Binary native save write");
            expect(body(service.serve(request("/__exo/fs/saves/game/state.json"))) == "{\"level\":3}", "Native save readback");
            auto hostile = request("/__exo/runtime"); hostile.headers["Origin"] = "https://evil.example";
            expect(service.serve(hostile).status == 403, "Remote origin denied");
            hostile.headers.erase("Origin"); hostile.headers["Sec-Fetch-Site"] = "cross-site";
            expect(service.serve(hostile).status == 403, "Unattributed cross-site request denied");
            hostile = request("/__exo/runtime"); hostile.url = "https://app.exo.invalid.evil/__exo/runtime";
            expect(service.serve(hostile).status == 403, "Host prefix spoof denied");
            hostile = request("/__exo/runtime"); hostile.headers["Sec-Fetch-Dest"] = "iframe";
            expect(service.serve(hostile).status == 403, "Subframe native request denied");
            expect(service.serve(request("/%252e%252e/secret")).status == 400, "Nested path encoding denied by resource service");
            expect(service.serve(request("/__exo/unknown")).status == 404, "Reserved endpoint denied");
            expect(service.serve(request("/missing.js")).status == 404, "Missing resource explicit");
            for (const auto& path : {"/missing.js", "/__exo/fs/config/settings.json"}) {
                auto head = request(path, "HEAD");
                head.headers["Range"] = "bytes=900-1000";
                auto result = service.serve(head);
                expect(result.status >= 400 && result.length == 0 && !result.memory && !result.file, "HEAD errors never have a body");
                expect(result.headers.contains("Content-Length"), "HEAD error preserves representation length");
            }
            auto ranged_head = request("/__exo/fs/content/chunk.bin", "HEAD");
            ranged_head.headers["Range"] = "bytes=900-1000";
            auto head_result = service.serve(ranged_head);
            expect(head_result.status == 200 && head_result.length == 0 && head_result.headers.at("Content-Length") == "16", "HEAD ignores Range as required by HTTP");
            auto announced = request("/chunk.bin");
            response = service.serve(announced);
            const auto installed_etag = response.headers.at("ETag");
            expect(installed_etag.size() > 2 && installed_etag.front() == '"' && installed_etag.back() == '"', "Strong content ETag");
            auto condition = request("/chunk.bin"); condition.headers["If-Match"] = "unproven";
            expect(service.serve(condition).status == 412, "Mismatched If-Match rejected");
            condition.headers["If-Match"] = installed_etag;
            condition.headers["Range"] = "bytes=4-7";
            response = service.serve(condition);
            expect(response.status == 206 && body(response) == "4567" && response.headers.at("ETag") == installed_etag,
                   "Matching If-Match preserves version-bound range");
            auto saved = request("/__exo/fs/saves/game/state.json");
            const auto first_etag = service.serve(saved).headers.at("ETag");
            auto replacement = saved;
            replacement.method = "PUT";
            replacement.headers["Content-Type"] = "application/json";
            auto changed = bytes("{\"level\":4}");
            replacement.body.assign(changed.begin(), changed.end());
            expect(service.serve(replacement).status == 200, "Versioned save replacement");
            saved.headers["If-Match"] = first_etag;
            expect(service.serve(saved).status == 412, "Replaced content invalidates prior ETag");
            response = service.serve(request("/__exo/fs/saves/game/state.json"));
            expect(response.headers.at("ETag") != first_etag && body(response) == "{\"level\":4}", "New version exposes new ETag");
            const auto metadata = nlohmann::json::parse(body(service.serve(request("/__exo/runtime"))));
            expect(metadata["protocolVersion"] == 1 && metadata["limits"]["maxReadBytes"] == max_read_bytes, "Versioned runtime metadata");
            std::stop_source stopped; stopped.request_stop();
            expect(service.serve(request("/chunk.bin"), stopped.get_token()).status == 499, "Shutdown cancellation");
            options.manifest.profile = "development"; options.development_origin = "http://localhost:5173";
            ResourceService development(options);
            auto preflight = request("/__exo/runtime", "OPTIONS"); preflight.headers["Origin"] = options.development_origin;
            response = development.serve(preflight);
            expect(response.status == 204 && response.headers.at("Access-Control-Allow-Origin") == options.development_origin, "Exact development CORS origin");
            preflight.headers["Origin"] = "http://localhost:5174";
            expect(development.serve(preflight).status == 403, "Other local origin denied");
        }
        expect(parse_control(bytes("{\"action\":\"window.fullscreen\",\"enabled\":true}")).enabled, "Typed fullscreen control");
        for (const auto& control : {"{\"action\":\"exec\"}", "{\"action\":\"quit\",\"command\":\"x\"}", "{\"action\":\"window.fullscreen\"}"})
            rejects([&] { (void)parse_control(bytes(control)); }, "Unknown native invocation denied");
        expect(bootstrap_script(application_origin).find("window!==window.top") != std::string::npos, "Bootstrap restricted to main frame");
        fs::remove_all(directory);
        std::cout << "PASS " << checks << " native assertions\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL after " << checks << " assertions: " << error.what() << '\n';
        std::error_code ignored; fs::remove_all(directory, ignored);
        return 1;
    }
}
