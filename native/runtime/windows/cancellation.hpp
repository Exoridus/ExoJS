#pragma once

#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <stop_token>
#include <string>
#include <string_view>

#include "exo/runtime/runtime.hpp"

namespace exo::runtime::windows {

struct RequestCancellation {
    explicit RequestCancellation(std::stop_token parent) : parent_stop(parent, [this] { source.request_stop(); }) {}
    std::stop_source source;
    std::stop_callback<std::function<void()>> parent_stop;
};

inline void validate_request_id(std::string_view id) {
    if (id.empty() || id.size() > 64 || !std::all_of(id.begin(), id.end(), [](unsigned char ch) {
        return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
            (ch >= '0' && ch <= '9') || ch == '-';
    })) throw Error(400, "request-id", "Invalid native cancellation identity");
}

// The index belongs to the host UI thread. Workers and response streams share
// only the thread-safe stop source, never this map. Weak entries cannot retain
// completed files or request bodies.
class CancellationRegistry {
public:
    explicit CancellationRegistry(std::size_t capacity = 128) : capacity_(capacity) {}

    std::shared_ptr<RequestCancellation> create(std::string_view id, std::stop_token parent) {
        if (id.empty()) return std::make_shared<RequestCancellation>(parent);
        validate_request_id(id);
        prune();
        if (entries_.contains(id)) throw Error(409, "request-id", "Native request identity is already active");
        if (entries_.size() >= capacity_) throw Error(503, "busy", "Native cancellation capacity is full");
        auto value = std::make_shared<RequestCancellation>(parent);
        entries_.emplace(std::string(id), value);
        return value;
    }

    bool cancel(std::string_view id) {
        validate_request_id(id);
        prune();
        const auto found = entries_.find(id);
        const auto value = found == entries_.end() ? nullptr : found->second.lock();
        if (!value) return false;
        value->source.request_stop();
        return true;
    }

    std::size_t active_count() {
        prune();
        return entries_.size();
    }

private:
    void prune() { std::erase_if(entries_, [](const auto& entry) { return entry.second.expired(); }); }

    std::map<std::string, std::weak_ptr<RequestCancellation>, std::less<>> entries_;
    std::size_t capacity_;
};

} // namespace exo::runtime::windows
