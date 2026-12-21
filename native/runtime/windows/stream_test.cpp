#include "body_stream.hpp"
#include "host_support.hpp"

#include <array>
#include <cstdlib>
#include <iostream>
#include <thread>

using namespace exo::runtime;
using exo::runtime::windows::BodyStream;
using exo::runtime::windows::LaunchOptions;
using exo::runtime::windows::validate_launch;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;

namespace {

int checks = 0;
void expect(bool success, const char* message) {
    ++checks;
    if (!success) throw std::runtime_error(message);
}

template <class Function>
void rejects(Function operation, const char* message) {
    try { operation(); }
    catch (const std::invalid_argument&) { expect(true, message); return; }
    throw std::runtime_error(message);
}

class PatternFile final : public exo::runtime::ReadFile {
public:
    std::uint64_t size() const noexcept override { return 5ULL * 1024 * 1024 * 1024; }
    std::string etag() const override { return "\"pattern\""; }
    std::size_t read_at(std::uint64_t offset, std::span<std::byte> bytes, std::stop_token stop) const override {
        if (stop.stop_requested()) throw Error(499, "cancelled", "cancelled");
        const auto count = static_cast<std::size_t>(std::min<std::uint64_t>(bytes.size(), size() - offset));
        for (std::size_t index = 0; index < count; ++index) bytes[index] = static_cast<std::byte>((offset + index) % 251);
        return count;
    }
};

} // namespace

int main() {
    const auto com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(com)) return 1;
    int result = 0;
    try {
        Response response;
        response.file = std::make_shared<PatternFile>();
        response.offset = (1ULL << 32) + 37;
        response.length = 100;
        std::stop_source stop;
        auto stream = Make<BodyStream>(response, stop.get_token());
        STATSTG stat{};
        expect(stream->Stat(&stat, STATFLAG_NONAME) == S_OK && stat.cbSize.QuadPart == 100, "Range stream reports the slice size");
        std::array<std::byte, 150> bytes{};
        ULONG read = 0;
        expect(stream->Read(bytes.data(), 3, &read) == S_OK && read == 3, "Read succeeds above 4 GiB");
        expect(bytes[0] == static_cast<std::byte>(response.offset % 251), "64-bit native offset is preserved");
        ComPtr<IStream> clone;
        expect(stream->Clone(&clone) == S_OK, "Clone succeeds");
        LARGE_INTEGER displacement{};
        displacement.QuadPart = -1;
        expect(clone->Seek(displacement, STREAM_SEEK_SET, nullptr) == STG_E_INVALIDFUNCTION, "Negative seek is rejected");
        displacement.QuadPart = -5;
        expect(clone->Seek(displacement, STREAM_SEEK_END, nullptr) == S_OK, "Range end seek succeeds");
        expect(clone->Read(bytes.data(), 10, &read) == S_FALSE && read == 5, "Range EOF truncates without reading adjacent content");
        expect(stream->Read(bytes.data(), 1, &read) == S_OK && bytes[0] == static_cast<std::byte>((response.offset + 3) % 251),
            "Clones own independent cursors");
        expect(stream->Write(bytes.data(), 1, &read) == STG_E_ACCESSDENIED && read == 0, "Response streams cannot modify files");
        ComPtr<IMarshal> marshal;
        expect(stream.As(&marshal) == S_OK, "Response streams provide free-threaded marshaling");
        stop.request_stop();
        expect(stream->Read(bytes.data(), 1, &read) == E_ABORT, "Shutdown cancels active stream reads");
        Response memory = json_response(200, "{}");
        auto memory_stream = Make<BodyStream>(memory, std::stop_token{});
        expect(memory_stream->Read(bytes.data(), 5, &read) == S_FALSE && read == 2, "Memory response obeys EOF");
        expect(memory_stream->Read(nullptr, 1, &read) == STG_E_INVALIDPOINTER && read == 0, "Null output is rejected without cursor changes");
        displacement.QuadPart = std::numeric_limits<LONGLONG>::min();
        expect(memory_stream->Seek(displacement, STREAM_SEEK_CUR, nullptr) == STG_E_INVALIDFUNCTION, "Extreme negative seek cannot overflow");
        Manifest release;
        LaunchOptions options;
        options.devtools = true;
        rejects([&] { validate_launch(release, options); }, "Release rejects developer tools");
        options.devtools = false;
        options.debug_port = 9222;
        rejects([&] { validate_launch(release, options); }, "Release rejects remote debugging");
        options.debug_port = 0;
        options.gpu_diagnostics = true;
        rejects([&] { validate_launch(release, options); }, "Release rejects developer GPU flags");
        options.gpu_diagnostics = false;
        options.profile = "development";
        rejects([&] { validate_launch(release, options); }, "Release cannot be promoted through a launch override");
        options.profile.clear();
        release.distribution = "evergreen";
        rejects([&] { validate_launch(release, options); }, "Standalone release cannot silently require an installed runtime");
        release.distribution = "fixed";
        options.url = "http://127.0.0.1:5173";
        rejects([&] { validate_launch(release, options); }, "Release rejects development navigation");
        Manifest development;
        development.profile = "development";
        options.url = "http://localhost.evil.example:5173";
        rejects([&] { validate_launch(development, options); }, "Development cannot trust a loopback lookalike");
        options.url = "http://127.0.0.1:5173";
        validate_launch(development, options);
        expect(development.profile == "development", "Explicit loopback development launch remains usable");
        std::cout << checks << " Windows stream and launch-policy contracts passed\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        result = 1;
    }
    CoUninitialize();
    return result;
}
