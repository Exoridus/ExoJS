#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <span>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace exo::runtime {

inline constexpr std::string_view application_origin = "https://app.exo.invalid";
inline constexpr std::uint64_t max_read_bytes = 16 * 1024 * 1024;
inline constexpr std::uint64_t max_write_bytes = 4 * 1024 * 1024;

class Error : public std::runtime_error {
public:
    Error(int status, std::string code, std::string message);
    int status;
    std::string code;
};

struct WindowOptions {
    int width = 1280;
    int height = 720;
    int min_width = 320;
    int min_height = 240;
    bool fullscreen = false;
};

struct Manifest {
    std::string id;
    std::string name;
    std::string version;
    std::string entry = "index.html";
    std::string content = "game";
    std::string profile = "release";
    std::string rendering = "auto";
    std::string distribution = "fixed";
    std::string runtime_path = "runtime";
    WindowOptions window;
    bool saves = false;
    bool config = false;
    bool cache = false;
    bool allow_fullscreen = false;
    bool cross_origin_isolation = true;
};

Manifest parse_manifest(std::string_view json);
Manifest load_manifest(const std::filesystem::path& path);
std::string validate_relative_path(std::string_view path);
std::string decode_url_path(std::string_view path);
std::string mime_type(std::string_view path);
bool is_loopback_development_url(std::string_view url);
std::string url_origin(std::string_view url);

struct ByteRange { std::uint64_t offset; std::uint64_t length; };
ByteRange parse_range(std::string_view value, std::uint64_t size);

// Every implementation owns an already-validated native file handle. Read calls
// use explicit offsets, so concurrent streams never share a mutable seek cursor.
class ReadFile {
public:
    virtual ~ReadFile() = default;
    virtual std::uint64_t size() const noexcept = 0;
    // Strong validator bound to this opened file object; changes when the path
    // is atomically replaced with new content.
    virtual std::string etag() const = 0;
    virtual std::size_t read_at(std::uint64_t offset, std::span<std::byte> destination,
                              std::stop_token stop = {}) const = 0;
};

class FileRoot {
public:
    explicit FileRoot(const std::filesystem::path& path, bool writable = false);
    ~FileRoot();
    FileRoot(const FileRoot&) = delete;
    FileRoot& operator=(const FileRoot&) = delete;
    std::shared_ptr<ReadFile> open(std::string_view relative) const;
    void write_atomic(std::string_view relative, std::span<const std::byte> bytes,
                      std::stop_token stop = {}) const;
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

using Headers = std::map<std::string, std::string, std::less<>>;
struct Request {
    std::string method;
    std::string url;
    Headers headers;
    std::vector<std::byte> body;
};

struct Response {
    int status = 200;
    std::string reason = "OK";
    Headers headers;
    std::shared_ptr<ReadFile> file;
    std::uint64_t offset = 0;
    std::uint64_t length = 0;
    std::shared_ptr<std::vector<std::byte>> memory;
};

struct HostInfo {
    std::string name = "exo-webview2";
    std::string version = "0.1.0";
    std::string browser_version;
    std::string platform = "windows";
    std::string architecture = "x64";
    bool native_window = true;
    bool cooperative_shutdown = true;
    bool native_cancellation = false;
};

struct ServiceOptions {
    Manifest manifest;
    std::filesystem::path application_directory;
    std::filesystem::path user_data_directory;
    HostInfo host;
    // Empty in packaged mode. Development privileges require this exact origin.
    std::string development_origin;
};

class ResourceService {
public:
    explicit ResourceService(ServiceOptions options);
    ~ResourceService();
    ResourceService(const ResourceService&) = delete;
    ResourceService& operator=(const ResourceService&) = delete;
    Response serve(const Request& request, std::stop_token stop = {}) const;
    void apply_response_policy(Response& response, const Request& request) const;
    bool trusted_request(const Request& request) const;
    const Manifest& manifest() const noexcept;
    std::string metadata_json() const;
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

Response json_response(int status, std::string_view json);
Response error_response(int status, std::string_view code, std::string_view message);
std::string bootstrap_script(std::string_view trusted_origin);

struct ControlRequest {
    enum class Action { fullscreen, quit, shutdown_complete } action;
    bool enabled = false;
};
ControlRequest parse_control(std::span<const std::byte> body);
ControlRequest authorize_control(const ResourceService& service, const Request& request);

} // namespace exo::runtime
