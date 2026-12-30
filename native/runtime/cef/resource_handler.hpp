#pragma once

#include <cstring>
#include <optional>

#include "include/base/cef_bind.h"
#include "include/base/cef_callback.h"
#include "include/cef_request_context_handler.h"
#include "include/cef_resource_handler.h"
#include "include/wrapper/cef_closure_task.h"

#include "cancellation.hpp"
#include "work_queue.hpp"

namespace exo::runtime::cef {

using windows::CancellationRegistry;
using windows::RequestCancellation;
using windows::WorkQueue;

struct Services {
    explicit Services(ServiceOptions options) : resources(std::move(options)) {}

    ResourceService resources;
    CancellationRegistry cancellations;
    WorkQueue workers;
    std::atomic_uint active = 0;
    std::weak_ptr<std::function<void(ControlRequest)>> control;
};

class Resource final : public CefResourceHandler, public CefResourceRequestHandler {
public:
    Resource(Services& services, std::string initiator, bool navigation)
        : services_(services), initiator_(std::move(initiator)), navigation_(navigation) {}

    ~Resource() override {
        if (counted_) --services_.active;
    }

    cef_return_value_t OnBeforeResourceLoad(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>,
            CefRefPtr<CefRequest> request, CefRefPtr<CefCallback>) override {
        if (!request->GetURL().ToString().starts_with(std::string(application_origin) + "/")) return RV_CONTINUE;
        // CEF otherwise slices the stream a second time before reading our HTTP 206 response.
        CefRequest::HeaderMap headers;
        request->GetHeaderMap(headers);
        std::erase_if(headers, [this](const auto& entry) {
            const auto key = entry.first.ToString();
            if (_stricmp(key.c_str(), "range") != 0) return false;
            range_ = entry.second.ToString();
            return true;
        });
        if (range_) request->SetHeaderMap(headers);
        return RV_CONTINUE;
    }

    CefRefPtr<CefResourceHandler> GetResourceHandler(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>,
                                                     CefRefPtr<CefRequest> request) override {
        const auto url = request->GetURL().ToString();
        if (!url.starts_with(std::string(application_origin) + "/")) return nullptr;
        request_.url = url;
        request_.method = request->GetMethod().ToString();
        try {
            const auto path = std::string_view(url).substr(application_origin.size() + 1);
            const auto raw = path.substr(0, path.find_first_of("?#"));
            const auto route = raw.empty() ? std::string() : decode_url_path(raw);
            const bool privileged = route.starts_with("__exo/");
            if (privileged && (navigation_ || initiator_ != application_origin)) {
                throw Error(403, "untrusted-origin", "Native request origin is not authorized");
            }

            CefRequest::HeaderMap headers;
            request->GetHeaderMap(headers);
            std::size_t header_bytes = 0;
            for (const auto& [name, value] : headers) {
                auto key = name.ToString();
                for (auto& ch : key) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
                auto text = value.ToString();
                header_bytes += key.size() + text.size();
                if (header_bytes > 32768 || request_.headers.size() >= 64) {
                    throw Error(431, "headers-too-large", "Too many request headers");
                }
                if (!request_.headers.emplace(std::move(key), std::move(text)).second) {
                    throw Error(400, "duplicate-header", "Duplicate request header");
                }
            }
            if (range_) request_.headers.emplace("range", *range_);
            // The no-referrer policy can serialize Origin as null on same-origin writes.
            // Only Chromium's independently reported initiator can resolve that ambiguity.
            const auto origin = request_.headers.find("origin");
            if (origin != request_.headers.end() && origin->second == "null" && initiator_ == application_origin) {
                origin->second = initiator_;
            }
            if (!services_.resources.trusted_request(request_)) {
                throw Error(403, "untrusted-origin", "Native request origin is not authorized");
            }
            const auto id = request_.headers.find("x-exo-request-id");
            const auto key = id == request_.headers.end() ? std::string_view{} : std::string_view(id->second);
            if (id != request_.headers.end() && (!privileged || key.empty())) {
                throw Error(400, "request-id", "Invalid native cancellation identity");
            }

            if (route == "__exo/cancel" && request_.method != "OPTIONS") {
                if (request_.method != "POST") throw Error(405, "method", "Cancellation requires POST");
                const auto type = request_.headers.find("content-type");
                if (type == request_.headers.end() || type->second != "application/json") {
                    throw Error(415, "content-type", "Cancellation requires application/json");
                }
                const auto cancelled = services_.cancellations.cancel(key);
                response_ = json_response(200, cancelled ? R"({"ok":true,"requested":true})" : R"({"ok":true,"requested":false})");
                ready_ = true;
            } else {
                if (services_.active >= 128) throw Error(503, "busy", "Native request capacity is full");
                ++services_.active;
                counted_ = true;
                cancellation_ = services_.cancellations.create(key, services_.workers.stop_token());
                control_ = route == "__exo/control" && request_.method != "OPTIONS";
            }
        } catch (const Error& error) {
            response_ = error_response(error.status, error.code, error.what());
            ready_ = true;
        } catch (const std::exception&) {
            response_ = error_response(500, "native-error", "Cannot dispatch native request");
            ready_ = true;
        }
        if (ready_) services_.resources.apply_response_policy(response_, request_);
        return this;
    }

    bool Open(CefRefPtr<CefRequest> native, bool& handle_request, CefRefPtr<CefCallback> callback) override {
        handle_request = true;
        if (ready_) return true;
        const CefRefPtr<Resource> self(this);
        if (!services_.workers.submit([self, native, callback](std::stop_token) {
            self->serve(native, callback);
        })) {
            response_ = error_response(503, "busy", "Native request queue is full");
            services_.resources.apply_response_policy(response_, request_);
            return true;
        }
        handle_request = false;
        return true;
    }

    void GetResponseHeaders(CefRefPtr<CefResponse> response, int64_t& length, CefString&) override {
        response->SetStatus(response_.status);
        response->SetStatusText(response_.reason);
        CefResponse::HeaderMap headers;
        for (const auto& [key, value] : response_.headers) headers.emplace(key, value);
        response->SetHeaderMap(headers);
        if (const auto type = response_.headers.find("Content-Type"); type != response_.headers.end()) {
            const auto separator = type->second.find(';');
            response->SetMimeType(type->second.substr(0, separator));
            if (type->second.ends_with("charset=utf-8")) response->SetCharset("utf-8");
        }
        // CEF synthesizes Content-Length from the stream length when it is known.
        length = request_.method == "HEAD" ? -1 : static_cast<int64_t>(response_.length);
    }

    bool Read(void* data, int bytes, int& read, CefRefPtr<CefResourceReadCallback>) override {
        read = 0;
        if (position_ == response_.length || bytes <= 0 || cancelled()) return false;
        const auto size = static_cast<std::size_t>(std::min<std::uint64_t>(bytes, response_.length - position_));
        try {
            if (response_.file) {
                read = static_cast<int>(response_.file->read_at(response_.offset + position_,
                    {static_cast<std::byte*>(data), size}, cancellation_->source.get_token()));
                if (read == 0) read = ERR_FAILED;
            } else if (response_.memory) {
                std::memcpy(data, response_.memory->data() + position_, size);
                read = static_cast<int>(size);
            }
        } catch (const Error& error) {
            read = error.status == 499 ? 0 : ERR_FAILED;
        } catch (const std::exception&) {
            read = ERR_FAILED;
        }
        if (read <= 0) return false;
        position_ += read;
        return true;
    }

    void Cancel() override {
        if (cancellation_) cancellation_->source.request_stop();
    }

private:
    bool cancelled() const { return cancellation_ && cancellation_->source.stop_requested(); }

    void read_body(CefRefPtr<CefRequest> native) {
        const auto post = native->GetPostData();
        if (!post) return;
        if (post->HasExcludedElements()) throw Error(400, "body", "Unsupported native request body");
        CefPostData::ElementVector elements;
        post->GetElements(elements);
        for (const auto& element : elements) {
            if (element->GetType() != PDE_TYPE_BYTES) throw Error(400, "body", "Native requests require binary byte bodies");
            const auto size = element->GetBytesCount();
            const auto offset = request_.body.size();
            if (size > max_write_bytes - offset) throw Error(413, "body_too_large", "Request exceeds the write limit");
            request_.body.resize(offset + size);
            if (size && element->GetBytes(size, request_.body.data() + offset) != size) {
                throw Error(400, "body", "Cannot read native request body");
            }
        }
    }

    void serve(CefRefPtr<CefRequest> native, CefRefPtr<CefCallback> callback) {
        try {
            if (cancelled()) throw Error(499, "cancelled", "Native request cancelled");
            read_body(native);
            if (control_) {
                const auto control = authorize_control(services_.resources, request_);
                const CefRefPtr<Resource> self(this);
                if (CefPostTask(TID_UI, base::BindOnce(&Resource::complete_control, self, control, callback))) return;
                throw Error(503, "busy", "Native window is closing");
            }
            response_ = services_.resources.serve(request_, cancellation_->source.get_token());
        } catch (const Error& error) {
            response_ = error_response(error.status, error.code, error.what());
        } catch (const std::exception&) {
            response_ = error_response(500, "native-error", "Native request failed");
        }
        complete(callback);
    }

    void complete_control(ControlRequest control, CefRefPtr<CefCallback> callback) {
        try {
            if (cancelled()) throw Error(499, "cancelled", "Native request cancelled");
            const auto dispatch = services_.control.lock();
            if (!dispatch) throw Error(503, "busy", "Native window is closing");
            (*dispatch)(control);
            response_ = json_response(200, R"({"ok":true})");
        } catch (const Error& error) {
            response_ = error_response(error.status, error.code, error.what());
        } catch (const std::exception&) {
            response_ = error_response(500, "native-error", "Native window control failed");
        }
        complete(callback);
    }

    void complete(CefRefPtr<CefCallback> callback) {
        services_.resources.apply_response_policy(response_, request_);
        callback->Continue();
    }

    Services& services_;
    std::string initiator_;
    std::optional<std::string> range_;
    bool navigation_;
    bool ready_ = false;
    bool counted_ = false;
    bool control_ = false;
    Request request_;
    Response response_;
    std::shared_ptr<RequestCancellation> cancellation_;
    std::uint64_t position_ = 0;
    IMPLEMENT_REFCOUNTING(Resource);
};

class LocalContext final : public CefRequestContextHandler {
public:
    explicit LocalContext(Services& services) : services_(services) {}

    CefRefPtr<CefResourceRequestHandler> GetResourceRequestHandler(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>,
            CefRefPtr<CefRequest> request, bool navigation, bool download, const CefString& initiator,
            bool& disable_default_handling) override {
        const auto url = request->GetURL().ToString();
        if (!navigation && !download && (url.starts_with("blob:") || url.starts_with("data:"))) return nullptr;
        disable_default_handling = true;
        return new Resource(services_, initiator.ToString(), navigation);
    }

private:
    Services& services_;
    IMPLEMENT_REFCOUNTING(LocalContext);
};

} // namespace exo::runtime::cef
