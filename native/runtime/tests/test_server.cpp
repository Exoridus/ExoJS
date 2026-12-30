// Test adapter only. Production Windows hosts use browser resource interception.
#include "exo/runtime/runtime.hpp"
#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <charconv>
#include <condition_variable>
#include <csignal>
#include <deque>
#include <iostream>
#include <mutex>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

using namespace exo::runtime;
namespace {
volatile std::sig_atomic_t stopping = 0;
void signal_stop(int) { stopping = 1; }
class Socket {
public:
    explicit Socket(int value) : value_(value) {}
    ~Socket() { if (value_ >= 0) close(value_); }
    int get() const { return value_; }
private:
    int value_;
};
bool send_all(int socket, const char* data, std::size_t size) {
    while (size > 0) {
        const auto count = send(socket, data, size, MSG_NOSIGNAL);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        data += count; size -= static_cast<std::size_t>(count);
    }
    return true;
}
std::string lower(std::string value) {
    for (auto& c : value) if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
    return value;
}
std::string trim(std::string_view text) {
    const auto first = text.find_first_not_of(" \t");
    if (first == std::string_view::npos) return {};
    const auto last = text.find_last_not_of(" \t");
    return std::string(text.substr(first, last - first + 1));
}
void connection(int value, const ResourceService& service, std::string_view authority) {
    Socket socket(value);
    timeval timeout{5, 0};
    setsockopt(socket.get(), SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    setsockopt(socket.get(), SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    Response response;
    Request request;
    try {
        std::array<char, 8192> block{};
        std::string wire;
        std::size_t split = std::string::npos;
        while ((split = wire.find("\r\n\r\n")) == std::string::npos) {
            const auto count = recv(socket.get(), block.data(), block.size(), 0);
            if (count <= 0) return;
            wire.append(block.data(), static_cast<std::size_t>(count));
            if (wire.size() > 32768) throw Error(413, "headers_too_large", "Request headers exceed test adapter limit");
        }
        const auto line_end = wire.find("\r\n");
        const auto first_space = wire.find(' ');
        const auto second_space = wire.find(' ', first_space + 1);
        if (first_space == std::string::npos || second_space == std::string::npos || second_space >= line_end) throw Error(400, "bad_http", "Malformed HTTP request");
        request.method = wire.substr(0, first_space);
        const auto path = wire.substr(first_space + 1, second_space - first_space - 1);
        if (path.empty() || path.front() != '/' || path.starts_with("//")) throw Error(400, "bad_http", "Absolute request targets are forbidden");
        request.url = std::string(application_origin) + path;
        auto cursor = line_end + 2;
        while (cursor < split) {
            const auto end = wire.find("\r\n", cursor);
            const auto colon = wire.find(':', cursor);
            if (colon >= end) throw Error(400, "bad_http", "Malformed request header");
            auto key = lower(wire.substr(cursor, colon - cursor));
            if (request.headers.contains(key)) throw Error(400, "bad_http", "Duplicate request header");
            request.headers.emplace(std::move(key), trim(std::string_view(wire).substr(colon + 1, end - colon - 1)));
            cursor = end + 2;
        }
        if (request.headers["host"] != authority) throw Error(403, "host_denied", "Test adapter only accepts its loopback authority");
        if (request.headers.contains("transfer-encoding")) throw Error(400, "bad_http", "Test adapter requires Content-Length");
        std::size_t length = 0;
        if (request.headers.contains("content-length")) {
            const auto& text = request.headers["content-length"];
            const auto parsed = std::from_chars(text.data(), text.data() + text.size(), length);
            if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size()) throw Error(400, "bad_http", "Invalid body length");
        }
        if (length > max_write_bytes) throw Error(413, "body_too_large", "Write is too large");
        const auto body_start = split + 4;
        if (wire.size() - body_start > length) throw Error(400, "bad_http", "Unexpected bytes after body");
        request.body.resize(length);
        auto copied = wire.size() - body_start;
        std::copy_n(reinterpret_cast<const std::byte*>(wire.data() + body_start), copied, request.body.data());
        while (copied < length) {
            const auto count = recv(socket.get(), request.body.data() + copied, length - copied, 0);
            if (count <= 0) return;
            copied += static_cast<std::size_t>(count);
        }
        // Same-origin browser requests may carry their real loopback Origin.
        response = service.serve(request);
    } catch (const Error& error) {
        response = error_response(error.status, error.code, error.what());
    } catch (...) {
        response = error_response(500, "internal_error", "Test adapter failed");
    }
    std::string headers = "HTTP/1.1 " + std::to_string(response.status) + " " + response.reason + "\r\nConnection: close\r\n";
    for (const auto& [key, val] : response.headers) headers += key + ": " + val + "\r\n";
    headers += "\r\n";
    if (!send_all(socket.get(), headers.data(), headers.size()) || request.method == "HEAD") return;
    if (response.memory) (void)send_all(socket.get(), reinterpret_cast<const char*>(response.memory->data()), response.memory->size());
    if (response.file) {
        std::array<std::byte, 65536> buffer{};
        std::uint64_t read = 0;
        try {
            while (read < response.length && !stopping) {
                const auto want = static_cast<std::size_t>(std::min<std::uint64_t>(buffer.size(), response.length - read));
                const auto count = response.file->read_at(response.offset + read, std::span(buffer.data(), want));
                if (count == 0 || !send_all(socket.get(), reinterpret_cast<const char*>(buffer.data()), count)) break;
                read += count;
            }
        } catch (...) { /* connection closes on a failed or cancelled stream */ }
    }
}
}

int main(int argc, char** argv) {
    try {
        std::filesystem::path manifest_path;
        std::filesystem::path data_path;
        unsigned port = 0;
        for (int i = 1; i < argc; ++i) {
            const std::string argument = argv[i];
            if (i + 1 >= argc) throw std::runtime_error("Missing argument value");
            if (argument == "--manifest") manifest_path = argv[++i];
            else if (argument == "--user-data") data_path = argv[++i];
            else if (argument == "--port") port = static_cast<unsigned>(std::stoul(argv[++i]));
            else throw std::runtime_error("Unknown test server argument");
        }
        if (manifest_path.empty() || data_path.empty() || port > 65535) throw std::runtime_error("Usage: --manifest PATH --user-data DIR [--port 0]");
        Socket listener(socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0));
        if (listener.get() < 0) throw std::runtime_error("Cannot create loopback socket");
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        address.sin_port = htons(static_cast<std::uint16_t>(port));
        if (bind(listener.get(), reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0 || listen(listener.get(), 32) != 0) throw std::runtime_error("Cannot bind test loopback server");
        socklen_t address_size = sizeof(address);
        if (getsockname(listener.get(), reinterpret_cast<sockaddr*>(&address), &address_size) != 0) throw std::runtime_error("Cannot inspect loopback port");
        const auto authority = "127.0.0.1:" + std::to_string(ntohs(address.sin_port));
        const auto origin = "http://" + authority;
        auto manifest = load_manifest(manifest_path);
        manifest.profile = "development";
        HostInfo host;
        host.name = "exo-native-test-server";
        host.platform = "linux";
        host.browser_version = "supplied-by-external-test-browser";
        host.native_window = false;
        host.cooperative_shutdown = false;
        ResourceService service({manifest, std::filesystem::absolute(manifest_path).parent_path(), data_path, host, origin});
        std::signal(SIGINT, signal_stop);
        std::signal(SIGTERM, signal_stop);
        std::signal(SIGPIPE, SIG_IGN);
        std::mutex mutex;
        std::condition_variable changed;
        std::deque<int> queue;
        bool finished = false;
        std::vector<std::thread> workers;
        for (int i = 0; i < 8; ++i) workers.emplace_back([&] {
            for (;;) {
                int client;
                {
                    std::unique_lock lock(mutex);
                    changed.wait(lock, [&] { return finished || !queue.empty(); });
                    if (queue.empty()) return;
                    client = queue.front(); queue.pop_front();
                }
                connection(client, service, authority);
            }
        });
        std::cout << nlohmann::json{{"event", "ready"}, {"port", ntohs(address.sin_port)}, {"origin", origin}, {"pid", getpid()}}.dump() << std::endl;
        while (!stopping) {
            pollfd ready{listener.get(), POLLIN, 0};
            if (poll(&ready, 1, 200) <= 0) continue;
            const int client = accept4(listener.get(), nullptr, nullptr, SOCK_CLOEXEC);
            if (client < 0) continue;
            {
                std::lock_guard lock(mutex);
                if (queue.size() >= 16) {
                    const std::string busy = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    (void)send_all(client, busy.data(), busy.size()); close(client);
                } else { queue.push_back(client); changed.notify_one(); }
            }
        }
        {
            std::lock_guard lock(mutex); finished = true;
            for (const auto client : queue) close(client);
            queue.clear();
        }
        changed.notify_all();
        for (auto& worker : workers) worker.join();
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
