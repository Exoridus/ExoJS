#include "exo/runtime/runtime.hpp"
#include <nlohmann/json.hpp>

#include <algorithm>
#include <charconv>
#include <fstream>
#include <limits>
#include <set>
#include <sstream>

namespace exo::runtime {
namespace {
using Json = nlohmann::json;

[[noreturn]] void invalid(std::string message) {
    throw Error(400, "invalid_request", std::move(message));
}

Json parse_json(std::string_view text, std::size_t limit) {
    if (text.empty() || text.size() > limit) invalid("JSON document size is invalid");
    std::vector<std::set<std::string>> keys;
    try {
        return Json::parse(text, [&](int depth, Json::parse_event_t event, Json& value) {
            if (depth > 16) invalid("JSON nesting is too deep");
            if (event == Json::parse_event_t::object_start) keys.emplace_back();
            if (event == Json::parse_event_t::key && !keys.back().insert(value.get<std::string>()).second)
                invalid("Duplicate JSON key");
            if (event == Json::parse_event_t::object_end) keys.pop_back();
            return true;
        });
    } catch (const Json::exception&) {
        invalid("Invalid JSON document");
    }
}

void only_keys(const Json& value, std::initializer_list<std::string_view> allowed) {
    if (!value.is_object()) invalid("Expected a JSON object");
    for (auto it = value.begin(); it != value.end(); ++it) {
        if (std::find(allowed.begin(), allowed.end(), it.key()) == allowed.end())
            invalid("Unknown configuration field: " + it.key());
    }
}

std::string string_field(const Json& object, std::string_view key, std::string fallback = {}) {
    const auto found = object.find(std::string(key));
    if (found == object.end()) return fallback;
    if (!found->is_string()) invalid("Expected string field: " + std::string(key));
    auto result = found->get<std::string>();
    if (result.empty() || result.size() > 1024 || std::any_of(result.begin(), result.end(), [](unsigned char c) { return c < 32 || c == 127; }))
        invalid("Invalid string field: " + std::string(key));
    return result;
}

bool bool_field(const Json& object, std::string_view key, bool fallback) {
    const auto found = object.find(std::string(key));
    if (found == object.end()) return fallback;
    if (!found->is_boolean()) invalid("Expected boolean field: " + std::string(key));
    return found->get<bool>();
}

int dimension(const Json& object, std::string_view key, int fallback) {
    const auto found = object.find(std::string(key));
    if (found == object.end()) return fallback;
    if (!found->is_number_integer() || *found < 64 || *found > 16384) invalid("Invalid window dimension");
    return found->get<int>();
}

bool one_of(std::string_view value, std::initializer_list<std::string_view> choices) {
    return std::find(choices.begin(), choices.end(), value) != choices.end();
}

std::uint64_t decimal(std::string_view value) {
    std::uint64_t result = 0;
    const auto parsed = std::from_chars(value.data(), value.data() + value.size(), result);
    if (value.empty() || parsed.ec != std::errc{} || parsed.ptr != value.data() + value.size())
        throw Error(416, "invalid_range", "Range requires unsigned decimal integers");
    return result;
}

std::string lower(std::string value) {
    for (auto& c : value) if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + ('a' - 'A'));
    return value;
}

std::string header(const Request& request, std::string_view name) {
    for (const auto& [key, value] : request.headers) if (lower(key) == name) return value;
    return {};
}

bool matches_if_match(std::string_view condition, std::string_view etag) {
    std::size_t start = 0;
    while (start <= condition.size()) {
        const auto end = condition.find(',', start);
        auto token = condition.substr(start, end == std::string_view::npos ? condition.size() - start : end - start);
        while (!token.empty() && (token.front() == ' ' || token.front() == '\t')) token.remove_prefix(1);
        while (!token.empty() && (token.back() == ' ' || token.back() == '\t')) token.remove_suffix(1);
        if (token == "*" || token == etag) return true;
        if (end == std::string_view::npos) break;
        start = end + 1;
    }
    return false;
}

std::string reason(int status) {
    switch (status) {
    case 200: return "OK";
    case 204: return "No Content";
    case 206: return "Partial Content";
    case 400: return "Bad Request";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 409: return "Conflict";
    case 412: return "Precondition Failed";
    case 413: return "Content Too Large";
    case 416: return "Range Not Satisfiable";
    case 429: return "Too Many Requests";
    case 499: return "Request Cancelled";
    case 503: return "Service Unavailable";
    default: return "Internal Server Error";
    }
}

void response_policy(Response& response, const ServiceOptions& options, const Request& request) {
    response.headers["X-Content-Type-Options"] = "nosniff";
    response.headers["Cache-Control"] = "no-store";
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin";
    response.headers["Referrer-Policy"] = "no-referrer";
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), clipboard-read=(), clipboard-write=()";
    response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'";
    if (options.manifest.cross_origin_isolation) {
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin";
        response.headers["Cross-Origin-Embedder-Policy"] = "require-corp";
    }
    const auto origin = header(request, "origin");
    if (!options.development_origin.empty() && origin == options.development_origin) {
        response.headers["Access-Control-Allow-Origin"] = origin;
        response.headers["Vary"] = "Origin";
        response.headers["Access-Control-Allow-Methods"] = "GET, HEAD, PUT, POST, OPTIONS";
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, Range, If-Match, X-Exo-Request-Id";
        response.headers["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Accept-Ranges, ETag";
        response.headers["Cross-Origin-Resource-Policy"] = "cross-origin";
    }
}
} // namespace

Error::Error(int status_value, std::string code_value, std::string message)
    : std::runtime_error(std::move(message)), status(status_value), code(std::move(code_value)) {}

std::string validate_relative_path(std::string_view path) {
    if (path.empty() || path.size() > 2048 || path.front() == '/' || path.back() == '/') invalid("Path must be relative and nonempty");
    for (unsigned char c : path) {
        if (c < 32 || c == 127 || std::string_view("\\:?*<>|\"%#").find(static_cast<char>(c)) != std::string_view::npos)
            invalid("Path contains a forbidden character");
    }
    std::size_t start = 0;
    while (start < path.size()) {
        const auto end = path.find('/', start);
        const auto part = path.substr(start, end == std::string_view::npos ? path.size() - start : end - start);
        if (part.empty() || part == "." || part == ".." || part.size() > 255 || part.back() == '.' || part.back() == ' ')
            invalid("Path contains an invalid component");
        auto stem = lower(std::string(part.substr(0, part.find('.'))));
        if (one_of(stem, {"con", "prn", "aux", "nul", "clock$", "conin$", "conout$"}) ||
            ((stem.starts_with("com") || stem.starts_with("lpt")) &&
             ((stem.size() == 4 && stem[3] >= '0' && stem[3] <= '9') || one_of(stem.substr(3), {"\xc2\xb9", "\xc2\xb2", "\xc2\xb3"}))))
            invalid("Path contains a reserved device name");
        if (end == std::string_view::npos) break;
        start = end + 1;
    }
    // Validate UTF-8 before conversion to a Windows native path.
    try { (void)Json(std::string(path)).dump(); }
    catch (const Json::exception&) { invalid("Path is not valid UTF-8"); }
    return std::string(path);
}

std::string decode_url_path(std::string_view path) {
    if (path.size() > 8192) invalid("URL path is too long");
    std::string decoded;
    decoded.reserve(path.size());
    const auto hex = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (std::size_t i = 0; i < path.size(); ++i) {
        if (path[i] != '%') { decoded += path[i]; continue; }
        if (i + 2 >= path.size() || hex(path[i + 1]) < 0 || hex(path[i + 2]) < 0) invalid("Invalid percent encoding");
        const char c = static_cast<char>(hex(path[i + 1]) * 16 + hex(path[i + 2]));
        if (c == '/' || c == '\\' || c == '%' || c == '\0') invalid("Encoded path separator or nested encoding");
        decoded += c;
        i += 2;
    }
    return validate_relative_path(decoded);
}

Manifest parse_manifest(std::string_view text) {
    auto json = parse_json(text, 64 * 1024);
    only_keys(json, {"formatVersion", "id", "name", "version", "entry", "content", "profile", "window", "runtime", "capabilities", "crossOriginIsolation"});
    if (!json.contains("formatVersion") || !json["formatVersion"].is_number_integer() || json["formatVersion"] != 1)
        invalid("Unsupported application manifest version");
    Manifest manifest;
    manifest.id = string_field(json, "id");
    manifest.name = string_field(json, "name");
    manifest.version = string_field(json, "version");
    if (manifest.id.empty() || manifest.id.size() > 128 || manifest.name.empty() || manifest.version.empty()) invalid("Application identity is required");
    if (manifest.id.front() < 'a' || manifest.id.front() > 'z' || manifest.id.find('.') == std::string::npos ||
        manifest.id.ends_with('.') || manifest.id.find("..") != std::string::npos ||
        std::any_of(manifest.id.begin(), manifest.id.end(), [](char c) { return !(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c != '.' && c != '-'; }))
        invalid("Application id must be a lowercase reverse-domain identifier");
    (void)validate_relative_path(manifest.id);
    manifest.entry = validate_relative_path(string_field(json, "entry", manifest.entry));
    if (!lower(manifest.entry).ends_with(".html")) invalid("Application entry must be an HTML file");
    manifest.content = validate_relative_path(string_field(json, "content", manifest.content));
    manifest.profile = string_field(json, "profile", manifest.profile);
    if (!one_of(manifest.profile, {"development", "debug", "profiling", "release"})) invalid("Invalid runtime profile");
    manifest.cross_origin_isolation = bool_field(json, "crossOriginIsolation", true);
    if (json.contains("window")) {
        const auto& w = json["window"];
        only_keys(w, {"width", "height", "minWidth", "minHeight", "fullscreen"});
        manifest.window.width = dimension(w, "width", 1280);
        manifest.window.height = dimension(w, "height", 720);
        manifest.window.min_width = dimension(w, "minWidth", 320);
        manifest.window.min_height = dimension(w, "minHeight", 240);
        manifest.window.fullscreen = bool_field(w, "fullscreen", false);
        if (manifest.window.min_width > manifest.window.width || manifest.window.min_height > manifest.window.height) invalid("Window size is below its minimum");
    }
    if (json.contains("runtime")) {
        const auto& r = json["runtime"];
        only_keys(r, {"rendering", "distribution", "path"});
        manifest.rendering = string_field(r, "rendering", "auto");
        manifest.distribution = string_field(r, "distribution", "fixed");
        manifest.runtime_path = validate_relative_path(string_field(r, "path", "runtime"));
        if (!one_of(manifest.rendering, {"auto", "webgl2", "webgpu"})) invalid("Invalid rendering requirement");
        if (!one_of(manifest.distribution, {"fixed", "evergreen", "cef"})) invalid("Invalid browser distribution");
        if (manifest.distribution == "cef" && r.contains("path")) invalid("CEF is bundled alongside its application executable");
        if (manifest.profile == "release" && manifest.distribution == "evergreen") invalid("Portable release builds require a bundled runtime");
    }
    if (json.contains("capabilities")) {
        const auto& c = json["capabilities"];
        only_keys(c, {"files", "window"});
        if (c.contains("files")) {
            only_keys(c["files"], {"saves", "config", "cache"});
            manifest.saves = bool_field(c["files"], "saves", false);
            manifest.config = bool_field(c["files"], "config", false);
            manifest.cache = bool_field(c["files"], "cache", false);
        }
        if (c.contains("window")) {
            only_keys(c["window"], {"fullscreen"});
            manifest.allow_fullscreen = bool_field(c["window"], "fullscreen", false);
        }
    }
    if (manifest.window.fullscreen && !manifest.allow_fullscreen) invalid("Fullscreen requires its manifest capability");
    return manifest;
}

Manifest load_manifest(const std::filesystem::path& path) {
    std::error_code ec;
    const auto size = std::filesystem::file_size(path, ec);
    if (ec || size > 64 * 1024) invalid("Application manifest is missing or oversized");
    std::ifstream input(path, std::ios::binary);
    std::string data(static_cast<std::size_t>(size), '\0');
    if (!input.read(data.data(), static_cast<std::streamsize>(data.size()))) invalid("Cannot read application manifest");
    return parse_manifest(data);
}

ByteRange parse_range(std::string_view value, std::uint64_t size) {
    if (!value.starts_with("bytes=") || size == 0) throw Error(416, "invalid_range", "Unsatisfiable byte range");
    const auto spec = value.substr(6);
    const auto dash = spec.find('-');
    if (dash == std::string_view::npos || spec.find(',', 0) != std::string_view::npos) throw Error(416, "invalid_range", "Only a single byte range is supported");
    if (dash == 0) {
        const auto suffix = decimal(spec.substr(1));
        if (suffix == 0) throw Error(416, "invalid_range", "Empty suffix range");
        const auto length = std::min(suffix, size);
        return {size - length, length};
    }
    const auto first = decimal(spec.substr(0, dash));
    const auto last = dash == spec.size() - 1 ? size - 1 : decimal(spec.substr(dash + 1));
    if (first >= size || first > last) throw Error(416, "invalid_range", "Unsatisfiable byte range");
    return {first, std::min(last, size - 1) - first + 1};
}

std::string mime_type(std::string_view path) {
    const auto dot = path.rfind('.');
    const auto extension = dot == std::string_view::npos ? std::string{} : lower(std::string(path.substr(dot)));
    static const std::map<std::string, std::string> types = {
        {".html", "text/html; charset=utf-8"}, {".js", "text/javascript; charset=utf-8"}, {".mjs", "text/javascript; charset=utf-8"},
        {".css", "text/css; charset=utf-8"}, {".json", "application/json"}, {".map", "application/json"},
        {".wasm", "application/wasm"}, {".png", "image/png"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"},
        {".webp", "image/webp"}, {".avif", "image/avif"}, {".gif", "image/gif"}, {".svg", "image/svg+xml"},
        {".ico", "image/x-icon"}, {".woff", "font/woff"}, {".woff2", "font/woff2"}, {".ttf", "font/ttf"},
        {".otf", "font/otf"}, {".ogg", "audio/ogg"}, {".opus", "audio/ogg"}, {".wav", "audio/wav"},
        {".mp3", "audio/mpeg"}, {".mp4", "video/mp4"}, {".webm", "video/webm"}, {".glb", "model/gltf-binary"},
        {".gltf", "model/gltf+json"}, {".txt", "text/plain; charset=utf-8"}, {".exopack", "application/vnd.exojs.pack"},
        {".exoa", "application/vnd.exojs.container"}, {".ktx2", "image/ktx2"}, {".xml", "application/xml; charset=utf-8"},
        {".vtt", "text/vtt; charset=utf-8"}, {".csv", "text/csv; charset=utf-8"}
    };
    const auto found = types.find(extension);
    return found == types.end() ? "application/octet-stream" : found->second;
}

std::string url_origin(std::string_view url) {
    const auto scheme = url.find("://");
    if (scheme == std::string_view::npos || url.find_first_of("\\\r\n\t ") != std::string_view::npos) invalid("Invalid URL");
    const auto end = url.find_first_of("/?#", scheme + 3);
    auto origin = std::string(url.substr(0, end));
    if (origin.find('@') != std::string::npos) invalid("URL credentials are forbidden");
    return origin;
}

bool is_loopback_development_url(std::string_view url) {
    try {
        if (!url.starts_with("http://")) return false;
        const auto origin = url_origin(url);
        auto authority = std::string_view(origin).substr(7);
        std::string_view port;
        if (authority.starts_with("[::1]")) {
            port = authority.substr(5);
        } else {
            const auto colon = authority.find(':');
            const auto host = authority.substr(0, colon);
            if (host != "127.0.0.1" && host != "localhost") return false;
            port = colon == std::string_view::npos ? std::string_view{} : authority.substr(colon);
        }
        if (port.empty()) return true;
        if (port.front() != ':' || port.size() < 2) return false;
        const auto number = decimal(port.substr(1));
        return number > 0 && number <= 65535;
    } catch (...) { return false; }
}

Response json_response(int status, std::string_view json) {
    Response response;
    response.status = status;
    response.reason = reason(status);
    response.memory = std::make_shared<std::vector<std::byte>>();
    const auto bytes = std::as_bytes(std::span(json.data(), json.size()));
    response.memory->assign(bytes.begin(), bytes.end());
    response.length = json.size();
    response.headers["Content-Type"] = "application/json; charset=utf-8";
    response.headers["Content-Length"] = std::to_string(response.length);
    return response;
}

Response error_response(int status, std::string_view code, std::string_view message) {
    return json_response(status, Json{{"error", {{"code", code}, {"message", message}}}}.dump());
}

struct ResourceService::Impl {
    ServiceOptions options;
    std::unique_ptr<FileRoot> content;
    std::map<std::string, std::unique_ptr<FileRoot>, std::less<>> storage;
    explicit Impl(ServiceOptions input)
        : options(std::move(input)) {
        if (!options.development_origin.empty() &&
            (options.manifest.profile != "development" || !is_loopback_development_url(options.development_origin) ||
             options.development_origin != url_origin(options.development_origin))) invalid("Invalid development origin policy");
        const auto& m = options.manifest;
        const auto content_path = options.application_directory / std::filesystem::path(std::u8string(m.content.begin(), m.content.end()));
        if (options.development_origin.empty() || std::filesystem::exists(content_path))
            content = std::make_unique<FileRoot>(content_path);
        for (const auto& [name, enabled] : std::vector<std::pair<std::string, bool>>{{"saves", m.saves}, {"config", m.config}, {"cache", m.cache}})
            if (enabled) storage.emplace(name, std::make_unique<FileRoot>(options.user_data_directory / name, true));
        // Fail before opening a window, rather than displaying a blank 404 page.
        if (options.development_origin.empty()) (void)content->open(m.entry);
    }
};

ResourceService::ResourceService(ServiceOptions options) : impl_(std::make_unique<Impl>(std::move(options))) {}
ResourceService::~ResourceService() = default;
const Manifest& ResourceService::manifest() const noexcept { return impl_->options.manifest; }
void ResourceService::apply_response_policy(Response& response, const Request& request) const {
    response_policy(response, impl_->options, request);
    if (request.method == "HEAD") {
        response.memory.reset();
        response.file.reset();
        response.length = 0;
    }
}

bool ResourceService::trusted_request(const Request& request) const {
    if (!request.url.starts_with(std::string(application_origin) + "/")) return false;
    const auto origin = header(request, "origin");
    if (!origin.empty() && origin != application_origin && origin != impl_->options.development_origin) return false;
    const auto site = header(request, "sec-fetch-site");
    if (site == "cross-site" && (origin.empty() || origin != impl_->options.development_origin)) return false;
    const auto destination = header(request, "sec-fetch-dest");
    return destination != "iframe" && destination != "frame" && destination != "object" && destination != "embed";
}

std::string ResourceService::metadata_json() const {
    const auto& m = impl_->options.manifest;
    const auto& h = impl_->options.host;
    return Json{
        {"protocolVersion", 1}, {"host", {{"name", h.name}, {"version", h.version}, {"browserVersion", h.browser_version}, {"platform", h.platform}, {"architecture", h.architecture}}},
        {"profile", m.profile}, {"capabilities", {{"files", {{"content", bool(impl_->content)}, {"saves", m.saves}, {"config", m.config}, {"cache", m.cache}}}, {"window", {{"fullscreen", m.allow_fullscreen && h.native_window}}}, {"shutdown", h.cooperative_shutdown}, {"cancellation", h.native_cancellation}}},
        {"limits", {{"maxReadBytes", max_read_bytes}, {"maxWriteBytes", max_write_bytes}, {"maxConcurrentRequests", 8}}},
        {"rendering", {{"configured", m.rendering}}}
    }.dump();
}

Response ResourceService::serve(const Request& request, std::stop_token stop) const {
    Response response;
    try {
        if (stop.stop_requested()) throw Error(499, "cancelled", "Request cancelled");
        if (!trusted_request(request)) throw Error(403, "origin_denied", "Request origin is not authorized");
        if (request.url.size() > 16384 || request.headers.size() > 64) invalid("Request exceeds protocol limits");
        if (request.body.size() > max_write_bytes) throw Error(413, "body_too_large", "Request exceeds the write limit");
        auto raw = std::string_view(request.url).substr(application_origin.size() + 1);
        raw = raw.substr(0, raw.find_first_of("?#"));
        const auto path = raw.empty() ? impl_->options.manifest.entry : decode_url_path(raw);
        if (request.method == "OPTIONS") {
            if (!path.starts_with("__exo/") || header(request, "origin") != impl_->options.development_origin || impl_->options.development_origin.empty())
                throw Error(403, "origin_denied", "Preflight origin is not authorized");
            response.status = 204;
            response.reason = reason(204);
            response.headers["Content-Length"] = "0";
        } else if (path == "__exo/runtime") {
            if (request.method != "GET" && request.method != "HEAD") throw Error(405, "method_not_allowed", "Metadata supports GET and HEAD");
            response = json_response(200, metadata_json());
            if (request.method == "HEAD") { response.memory.reset(); response.length = 0; }
        } else {
            const FileRoot* root = impl_->content.get();
            std::string relative = path;
            const bool native_file = path.starts_with("__exo/fs/");
            bool writable = false;
            if (native_file) {
                const auto sub = std::string_view(path).substr(9);
                const auto slash = sub.find('/');
                if (slash == std::string_view::npos) invalid("Missing filesystem path");
                const auto name = sub.substr(0, slash);
                relative = validate_relative_path(sub.substr(slash + 1));
                if (name != "content") {
                    const auto found = impl_->storage.find(name);
                    if (found == impl_->storage.end()) throw Error(403, "capability_denied", "Storage capability is not enabled");
                    root = found->second.get();
                    writable = true;
                }
            } else if (path.starts_with("__exo/")) {
                throw Error(404, "not_found", "Unknown native endpoint");
            }
            if (!root) throw Error(404, "not_found", "No local content root is mounted in this development session");
            if (request.method == "PUT") {
                if (!writable) throw Error(403, "read_only", "This content root is read-only");
                if (!header(request, "if-match").empty()) throw Error(412, "precondition_failed", "Conditional writes are not supported");
                root->write_atomic(relative, request.body, stop);
                response = json_response(200, "{\"ok\":true}");
            } else {
                if (request.method != "GET" && request.method != "HEAD") throw Error(405, "method_not_allowed", "Content supports GET and HEAD");
                response.file = root->open(relative);
                const auto etag = response.file->etag();
                response.headers["ETag"] = etag;
                const auto if_match = header(request, "if-match");
                if (!if_match.empty() && !matches_if_match(if_match, etag))
                    throw Error(412, "precondition_failed", "Resource version does not match If-Match");
                const auto size = response.file->size();
                response.length = size;
                response.headers["Accept-Ranges"] = "bytes";
                response.headers["Content-Type"] = mime_type(relative);
                if (native_file) response.headers["Content-Type"] = "application/octet-stream";
                const auto range = header(request, "range");
                if (lower(range).starts_with("bytes=") && request.method == "GET" && header(request, "if-range").empty()) {
                    try {
                        const auto selected = parse_range("bytes=" + range.substr(6), size);
                        response.offset = selected.offset;
                        response.length = selected.length;
                        response.status = 206;
                        response.reason = reason(206);
                        response.headers["Content-Range"] = "bytes " + std::to_string(selected.offset) + "-" + std::to_string(selected.offset + selected.length - 1) + "/" + std::to_string(size);
                    } catch (const Error&) {
                        response = error_response(416, "invalid_range", "Unsatisfiable byte range");
                        response.headers["Content-Range"] = "bytes */" + std::to_string(size);
                        response.headers["ETag"] = etag;
                        apply_response_policy(response, request);
                        return response;
                    }
                }
                if (native_file && request.method == "GET" && response.length > max_read_bytes)
                    throw Error(413, "read_too_large", "Use bounded byte ranges for native file reads");
                response.headers["Content-Length"] = std::to_string(response.length);
                if (request.method == "HEAD") { response.file.reset(); response.length = 0; }
            }
        }
    } catch (const Error& error) {
        response = error_response(error.status, error.code, error.what());
    } catch (const std::exception&) {
        response = error_response(500, "internal_error", "Native request failed");
    }
    apply_response_policy(response, request);
    return response;
}

std::string bootstrap_script(std::string_view trusted_origin) {
    const auto encoded = Json(std::string(trusted_origin)).dump();
    return "(()=>{if(window!==window.top||location.origin!==" + encoded + ")return;Object.defineProperty(window,'__EXO_DESKTOP__',{value:Object.freeze({protocolVersion:1,endpoint:'https://app.exo.invalid'}),writable:false,configurable:false});})();";
}

ControlRequest parse_control(std::span<const std::byte> body) {
    const auto json = parse_json(std::string_view(reinterpret_cast<const char*>(body.data()), body.size()), 1024);
    only_keys(json, {"action", "enabled"});
    const auto action = string_field(json, "action");
    if (action == "window.fullscreen") {
        if (!json.contains("enabled")) invalid("Fullscreen requires enabled");
        return {ControlRequest::Action::fullscreen, bool_field(json, "enabled", false)};
    }
    if (json.contains("enabled")) invalid("Unexpected control parameter");
    if (action == "quit") return {ControlRequest::Action::quit, false};
    if (action == "shutdown.complete") return {ControlRequest::Action::shutdown_complete, false};
    invalid("Unknown native control action");
}

ControlRequest authorize_control(const ResourceService& service, const Request& request) {
    if (request.method != "POST") throw Error(405, "method", "Controls require POST");
    if (!service.trusted_request(request)) throw Error(403, "untrusted-origin", "Native request origin is not authorized");
    if (header(request, "content-type") != "application/json") {
        throw Error(415, "content-type", "Native controls require application/json");
    }
    const auto control = parse_control(request.body);
    if (control.action == ControlRequest::Action::fullscreen && !service.manifest().allow_fullscreen) {
        throw Error(403, "capability-denied", "Window fullscreen capability is disabled");
    }
    return control;
}
} // namespace exo::runtime
