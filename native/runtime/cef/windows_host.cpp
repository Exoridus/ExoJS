#include <windows.h>

#include <cstdlib>

#include "include/cef_app.h"
#include "include/cef_browser.h"
#include "include/cef_client.h"
#include "include/cef_context_menu_handler.h"
#include "include/cef_download_handler.h"
#include "include/cef_keyboard_handler.h"
#include "include/cef_permission_handler.h"
#include "include/cef_sandbox_win.h"
#include "include/cef_version.h"

#include "resource_handler.hpp"
#include "host_support.hpp"
#include "lifecycle.hpp"

namespace {

using namespace exo::runtime;
using namespace exo::runtime::windows;
using exo::runtime::cef::LocalContext;
using exo::runtime::cef::Services;
using Clock = LifecycleDeadlines::Clock;

class RendererApp final : public CefApp, public CefRenderProcessHandler {
public:
    CefRefPtr<CefRenderProcessHandler> GetRenderProcessHandler() override { return this; }

    void OnContextCreated(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, CefRefPtr<CefV8Context> context) override {
        if (!frame->IsMain() || !frame->GetURL().ToString().starts_with(std::string(application_origin) + "/")) return;
        CefRefPtr<CefV8Value> result;
        CefRefPtr<CefV8Exception> error;
        context->Eval(bootstrap_script(application_origin), frame->GetURL(), 1, result, error);
    }

private:
    IMPLEMENT_REFCOUNTING(RendererApp);
};

class WindowClient final : public CefClient, public CefLifeSpanHandler,
                           public CefRequestHandler, public CefPermissionHandler,
                           public CefLoadHandler, public CefContextMenuHandler,
                           public CefDisplayHandler, public CefKeyboardHandler, public CefDownloadHandler {
public:
    WindowClient(const LaunchOptions& options, std::string url, Services* services, std::filesystem::path profile,
                 std::jthread& shutdown_watchdog, Log& log)
        : options_(options), url_(std::move(url)), origin_(services ? std::string(application_origin) : url_origin(url_)),
          services_(services), profile_(std::move(profile)), shutdown_watchdog_(shutdown_watchdog), log_(log),
          manifest_(services ? services->resources.manifest() : Manifest{}) {
        if (services_) {
            control_ = std::make_shared<std::function<void(ControlRequest)>>([this](ControlRequest control) {
                switch (control.action) {
                case ControlRequest::Action::fullscreen:
                    if (closing_) throw Error(503, "busy", "Native window is closing");
                    set_fullscreen(control.enabled);
                    break;
                case ControlRequest::Action::quit:
                    PostMessageW(window_, WM_CLOSE, 0, 0);
                    break;
                case ControlRequest::Action::shutdown_complete:
                    if (closing_) acknowledged_ = Clock::now();
                    break;
                }
            });
            services_->control = control_;
        }
    }

    CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
    CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
    CefRefPtr<CefPermissionHandler> GetPermissionHandler() override { return this; }
    CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
    CefRefPtr<CefContextMenuHandler> GetContextMenuHandler() override { return this; }
    CefRefPtr<CefDownloadHandler> GetDownloadHandler() override { return this; }
    CefRefPtr<CefKeyboardHandler> GetKeyboardHandler() override { return this; }
    CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }

    void create_window(HINSTANCE instance, int show) {
        const auto title = services_ ? wide(manifest_.name) : std::wstring(L"ExoJS CEF comparison");
        WNDCLASSEXW type{sizeof(WNDCLASSEXW)};
        type.hInstance = instance;
        type.lpfnWndProc = window_proc;
        type.lpszClassName = L"ExoJSCefWindow";
        type.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        if (!RegisterClassExW(&type)) throw std::runtime_error("Cannot register CEF window");
        const auto dpi = static_cast<int>(GetDpiForSystem());
        RECT bounds{0, 0, MulDiv(manifest_.window.width, dpi, 96), MulDiv(manifest_.window.height, dpi, 96)};
        if (!AdjustWindowRectExForDpi(&bounds, WS_OVERLAPPEDWINDOW, FALSE, 0, static_cast<UINT>(dpi))) {
            throw std::runtime_error("Cannot calculate CEF window bounds");
        }
        window_ = CreateWindowExW(0, type.lpszClassName, title.c_str(), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            CW_USEDEFAULT, CW_USEDEFAULT, bounds.right - bounds.left, bounds.bottom - bounds.top,
            nullptr, nullptr, instance, this);
        if (!window_) throw std::runtime_error("Cannot create CEF window");
        set_window_icons(GetDpiForWindow(window_));
        if (!SetTimer(window_, 1, 50, nullptr)) throw std::runtime_error("Cannot start CEF lifecycle timer");
        if (options_.exit_after_ms && !SetTimer(window_, 2, options_.exit_after_ms, nullptr)) {
            throw std::runtime_error("Cannot start timed exit");
        }
        deadlines_.begin_startup(Clock::now());
        ShowWindow(window_, show);
        if (manifest_.window.fullscreen) set_fullscreen(true);
        GetClientRect(window_, &bounds);
        CefWindowInfo window_info;
        window_info.SetAsChild(window_, CefRect(0, 0, bounds.right, bounds.bottom));
        window_info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;
        CefBrowserSettings settings;
        CefRefPtr<CefRequestContext> context;
        if (services_) {
            CefRequestContextSettings context_settings;
            CefString(&context_settings.cache_path) = profile_.native();
            context = CefRequestContext::CreateContext(context_settings, new LocalContext(*services_));
            if (!context) throw std::runtime_error("Cannot create managed CEF request context");
        }
        if (!CefBrowserHost::CreateBrowser(window_info, this, url_, settings, nullptr, context)) {
            throw std::runtime_error("Cannot create windowed CEF browser");
        }
    }

    void OnAfterCreated(CefRefPtr<CefBrowser> browser) override {
        ++browser_count_;
        if (browser->IsPopup()) return;
        browser_ = browser;
        log_.event("browser.controller", {{"host", host_name()}, {"browserPid", GetCurrentProcessId()}});
        resize();
        if (closing_) close_browser();
        else if (options_.devtools) {
            CefWindowInfo window_info;
            window_info.SetAsPopup(window_, "ExoJS CEF DevTools");
            CefBrowserSettings settings;
            browser_->GetHost()->ShowDevTools(window_info, this, settings, CefPoint());
        }
    }

    bool OnBeforePopup(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, int, const CefString&, const CefString&,
                       CefLifeSpanHandler::WindowOpenDisposition, bool, const CefPopupFeatures&, CefWindowInfo&,
                       CefRefPtr<CefClient>&, CefBrowserSettings&, CefRefPtr<CefDictionaryValue>&, bool*) override {
        return true;
    }

    void OnBeforeClose(CefRefPtr<CefBrowser> browser) override {
        --browser_count_;
        if (browser_ && browser->GetIdentifier() == browser_->GetIdentifier()) {
            arm_shutdown_watchdog();
            control_.reset();
            if (services_) services_->workers.close();
            browser_ = nullptr;
            log_.event("browser.closed", {{"host", host_name()}});
            if (window_) DestroyWindow(window_);
        }
        if (browser_count_ == 0) CefQuitMessageLoop();
    }

    bool OnBeforeBrowse(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefRefPtr<CefRequest> request,
                        bool, bool) override {
        if (browser->IsPopup()) return false;
        const auto uri = request->GetURL().ToString();
        try {
            if ((!services_ || frame->IsMain()) && url_origin(uri) == origin_) return false;
        } catch (const std::exception&) {}
        log_.event("navigation.denied");
        return true;
    }

    bool OnRequestMediaAccessPermission(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, const CefString&, uint32_t,
                                        CefRefPtr<CefMediaAccessCallback> callback) override {
        callback->Cancel();
        return true;
    }

    bool OnShowPermissionPrompt(CefRefPtr<CefBrowser>, uint64_t, const CefString&, uint32_t,
                                CefRefPtr<CefPermissionPromptCallback> callback) override {
        callback->Continue(CEF_PERMISSION_RESULT_DENY);
        return true;
    }

    void OnBeforeContextMenu(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, CefRefPtr<CefContextMenuParams>,
                             CefRefPtr<CefMenuModel> model) override {
        model->Clear();
    }

    bool CanDownload(CefRefPtr<CefBrowser>, const CefString&, const CefString&) override { return false; }

    bool OnPreKeyEvent(CefRefPtr<CefBrowser> browser, const CefKeyEvent& event, CefEventHandle, bool*) override {
        if (!services_ || browser->IsPopup() || event.type != KEYEVENT_RAWKEYDOWN || event.windows_key_code != VK_F11) return false;
        if (manifest_.allow_fullscreen && !closing_) {
            try {
                set_fullscreen(!fullscreen_.enabled());
            } catch (const std::exception& error) {
                fail(error.what());
            }
        }
        return true;
    }

    void OnFullscreenModeChange(CefRefPtr<CefBrowser> browser, bool fullscreen) override {
        if (!services_ || browser->IsPopup() || closing_) return;
        if (!manifest_.allow_fullscreen) {
            if (fullscreen) browser->GetHost()->ExitFullscreen(false);
            return;
        }
        try {
            set_fullscreen(fullscreen);
        } catch (const std::exception& error) {
            fail(error.what());
        }
    }

    void OnLoadEnd(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int status) override {
        if (!browser->IsPopup() && frame->IsMain()) {
            loaded_ = status >= 200 && status < 400;
            deadlines_.startup_complete();
            log_.event("page.navigation", {{"success", loaded_}, {"httpStatus", status}});
            if (!loaded_) fail("CEF application navigation failed");
        }
    }

    void OnLoadError(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, ErrorCode error,
                     const CefString&, const CefString&) override {
        if (!browser->IsPopup() && frame->IsMain() && error != ERR_ABORTED) {
            log_.event("page.navigation", {{"success", false}, {"error", static_cast<int>(error)}});
            fail("CEF application navigation failed");
        }
    }

    void OnRenderProcessTerminated(CefRefPtr<CefBrowser> browser, TerminationStatus status, int error_code, const CefString&) override {
        if (browser->IsPopup()) return;
        log_.event("browser.process-failed", {{"status", static_cast<int>(status)}, {"errorCode", error_code}});
        fail("CEF renderer terminated");
    }

    void destroy_window() {
        if (window_) DestroyWindow(window_);
    }

    int exit_code() const { return exit_code_; }

private:
    const char* host_name() const { return services_ ? "exo-cef" : "cef-comparison"; }

    void request_close() {
        if (closing_) return;
        closing_ = true;
        close_requested_ = Clock::now();
        deadlines_.startup_complete();
        arm_shutdown_watchdog();
        log_.event("host.shutdown-requested");
        if (services_ && browser_ && loaded_) {
            const auto frame = browser_->GetMainFrame();
            frame->ExecuteJavaScript("window.dispatchEvent(new CustomEvent('exo:shutdown',{detail:{deadlineMs:1500}}))",
                frame->GetURL(), 1);
        } else {
            close_browser();
        }
    }

    void arm_shutdown_watchdog() {
        if (shutdown_watchdog_.joinable()) return;
        // The native window can disappear before CEF has released its last browser or worker.
        shutdown_watchdog_ = std::jthread([](std::stop_token stop) {
            std::mutex mutex;
            std::condition_variable_any wake;
            std::unique_lock lock(mutex);
            wake.wait_for(lock, stop, std::chrono::seconds(10), [] { return false; });
            if (!stop.stop_requested()) std::_Exit(70);
        });
    }

    void close_browser() {
        if (!browser_ || browser_closing_) return;
        browser_closing_ = true;
        browser_->GetHost()->CloseDevTools();
        browser_->GetHost()->CloseBrowser(true);
    }

    void fail(std::string_view message) {
        exit_code_ = 70;
        log_.event("host.failed", {{"error", message}});
        if (!closing_) request_close();
        close_browser();
    }

    void tick() {
        const auto now = Clock::now();
        if (deadlines_.startup_expired(now)) fail("CEF startup timed out");
        if (closing_ && (!services_ || !loaded_ || now - close_requested_ >= std::chrono::milliseconds(1500) ||
            (acknowledged_ && now - *acknowledged_ >= std::chrono::milliseconds(50)))) close_browser();
    }

    void resize() {
        if (!browser_ || !window_) return;
        RECT bounds{};
        if (!GetClientRect(window_, &bounds)) return;
        const auto child = browser_->GetHost()->GetWindowHandle();
        if (child) SetWindowPos(child, nullptr, 0, 0, bounds.right, bounds.bottom, SWP_NOZORDER | SWP_NOACTIVATE);
    }

    void set_fullscreen(bool value) {
        if (!fullscreen_.set(window_, value)) return;
        resize();
        log_.event("window.fullscreen", {{"enabled", value}, {"mode", "borderless"}});
    }

    void set_window_icons(UINT dpi) {
        const auto update = [this, dpi](HICON& current, WPARAM slot, int width, int height) {
            // The pinned bootstrap uses IDI_APPLICATION (32512) for its primary icon group.
            const auto icon = static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr), IDI_APPLICATION,
                IMAGE_ICON, GetSystemMetricsForDpi(width, dpi), GetSystemMetricsForDpi(height, dpi), 0));
            if (!icon) return;
            SendMessageW(window_, WM_SETICON, slot, reinterpret_cast<LPARAM>(icon));
            if (current) DestroyIcon(current);
            current = icon;
        };
        update(large_icon_, ICON_BIG, SM_CXICON, SM_CYICON);
        update(small_icon_, ICON_SMALL, SM_CXSMICON, SM_CYSMICON);
    }

    static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        auto* self = reinterpret_cast<WindowClient*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (message == WM_NCCREATE) {
            self = static_cast<WindowClient*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
            self->window_ = window;
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        }
        if (!self) return DefWindowProcW(window, message, wparam, lparam);
        try {
            switch (message) {
            case WM_CLOSE:
                if (!self->closing_) {
                    self->request_close();
                    return 0;
                }
                // CEF sends WM_CLOSE again when the native parent can be destroyed.
                if (!self->browser_closing_ || !self->browser_ || !self->browser_->GetHost()->TryCloseBrowser()) return 0;
                break;
            case WM_TIMER:
                if (wparam == 1) self->tick();
                if (wparam == 2) {
                    KillTimer(window, 2);
                    self->request_close();
                }
                return 0;
            case WM_SIZE:
                self->resize();
                return 0;
            case WM_DPICHANGED:
                self->set_window_icons(LOWORD(wparam));
                if (!self->fullscreen_.enabled()) {
                    const auto* bounds = reinterpret_cast<const RECT*>(lparam);
                    SetWindowPos(window, nullptr, bounds->left, bounds->top, bounds->right - bounds->left,
                        bounds->bottom - bounds->top, SWP_NOZORDER | SWP_NOACTIVATE);
                }
                self->resize();
                return 0;
            case WM_GETMINMAXINFO:
                apply_min_window_size(window, self->manifest_.window, *reinterpret_cast<MINMAXINFO*>(lparam));
                return 0;
            case WM_SETFOCUS:
                if (self->browser_) self->browser_->GetHost()->SetFocus(true);
                return 0;
            case WM_DESTROY:
                self->window_ = nullptr;
                return 0;
            case WM_NCDESTROY:
                if (self->large_icon_) DestroyIcon(self->large_icon_);
                if (self->small_icon_) DestroyIcon(self->small_icon_);
                self->large_icon_ = self->small_icon_ = nullptr;
                break;
            default:
                break;
            }
        } catch (const std::exception& error) {
            self->fail(error.what());
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    LaunchOptions options_;
    std::string url_;
    std::string origin_;
    Services* services_;
    std::filesystem::path profile_;
    std::jthread& shutdown_watchdog_;
    Log& log_;
    Manifest manifest_;
    std::shared_ptr<std::function<void(ControlRequest)>> control_;
    HWND window_ = nullptr;
    HICON large_icon_ = nullptr;
    HICON small_icon_ = nullptr;
    BorderlessWindow fullscreen_;
    CefRefPtr<CefBrowser> browser_;
    LifecycleDeadlines deadlines_;
    Clock::time_point close_requested_{};
    std::optional<Clock::time_point> acknowledged_;
    bool loaded_ = false;
    bool closing_ = false;
    bool browser_closing_ = false;
    int browser_count_ = 0;
    int exit_code_ = 0;
    IMPLEMENT_REFCOUNTING(WindowClient);
};

class BrowserApp final : public CefApp, public CefBrowserProcessHandler {
public:
    BrowserApp(HINSTANCE instance, int show, const LaunchOptions& options, std::string url, Services* services,
               const std::filesystem::path& profile, std::jthread& shutdown_watchdog, Log& log)
        : instance_(instance), show_(show), options_(options), services_(services),
          client_(new WindowClient(options, std::move(url), services, profile, shutdown_watchdog, log)), log_(log) {}

    CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }

    void OnBeforeCommandLineProcessing(const CefString& process_type, CefRefPtr<CefCommandLine> command_line) override {
        if (!process_type.empty()) return;
        if (options_.debug_port) command_line->AppendSwitchWithValue("remote-debugging-address", "127.0.0.1");
        if (options_.gpu_diagnostics) command_line->AppendSwitch("enable-webgpu-developer-features");
        if (services_) {
            command_line->AppendSwitch("disable-background-networking");
            command_line->AppendSwitch("disable-extensions");
            command_line->AppendSwitch("dns-prefetch-disable");
            command_line->AppendSwitch("no-pings");
            command_line->AppendSwitchWithValue("host-resolver-rules", "MAP * ~NOTFOUND");
            command_line->AppendSwitchWithValue("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
        }
    }

    void OnContextInitialized() override {
        try {
            if (!options_.doctor) client_->create_window(instance_, show_);
        } catch (const std::exception& error) {
            failed_ = true;
            log_.event("host.start-failed", {{"error", error.what()}});
            client_->destroy_window();
            CefQuitMessageLoop();
        }
    }

    int exit_code() const { return failed_ ? 70 : client_->exit_code(); }

private:
    HINSTANCE instance_;
    int show_;
    LaunchOptions options_;
    Services* services_;
    CefRefPtr<WindowClient> client_;
    Log& log_;
    bool failed_ = false;
    IMPLEMENT_REFCOUNTING(BrowserApp);
};

int run(HINSTANCE instance, int show, void* sandbox_info) {
    if (!sandbox_info) return 78;
    CefMainArgs arguments(instance);
    const auto subprocess_exit = CefExecuteProcess(arguments, new RendererApp, sandbox_info);
    if (subprocess_exit >= 0) return subprocess_exit;

    const auto started = Clock::now();
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    const auto options = parse_options();
    const auto host = options.comparison ? "cef-comparison" : "exo-cef";
    const auto browser_version = std::to_string(cef_version_info(4)) + "." + std::to_string(cef_version_info(5)) + "." +
        std::to_string(cef_version_info(6)) + "." + std::to_string(cef_version_info(7));
    if (options.version) {
        std::cout << nlohmann::json{{"host", host}, {"cefVersion", CEF_VERSION}, {"browserVersion", browser_version}}.dump() << '\n';
        return 0;
    }

    Manifest manifest;
    std::string url;
    if (options.comparison) {
        if (options.explicit_manifest || std::filesystem::exists(options.manifest)) {
            throw std::invalid_argument("CEF comparison requires an unpackaged build without an application manifest");
        }
        if (!is_loopback_development_url(options.url)) throw std::invalid_argument("CEF comparison requires an explicit loopback --url");
        if (options.doctor || !options.profile.empty()) throw std::invalid_argument("CEF comparison has only a comparison profile");
        manifest.id = "org.exojs.runtime.cef-comparison";
        manifest.profile = "comparison";
        url = options.url;
    } else {
        manifest = load_manifest(options.manifest);
        validate_launch(manifest, options);
        if (manifest.distribution != "cef") throw std::invalid_argument("The CEF executable requires runtime.distribution 'cef'");
        if (!options.url.empty()) throw std::invalid_argument("CEF application profiles load built local content");
        url = std::string(application_origin) + "/" + manifest.entry;
    }

    const InstanceLock instance_lock(manifest.id);
    const auto data = local_data_directory(manifest.id);
    const auto session = session_name();
    const auto log_path = options.log_file.empty() ? data / L"logs" / (session + L".jsonl") : std::filesystem::absolute(options.log_file);
    Log log(log_path, started);
    log.event("host.start", {{"host", host}, {"cefVersion", CEF_VERSION}, {"browserVersion", browser_version},
        {"sourceCommit", EXO_RUNTIME_SOURCE_REVISION}, {"gpuDiagnostics", options.gpu_diagnostics},
        {"debugPort", options.debug_port}, {"presentation", "windowed-alloy"}, {"nativeServices", !options.comparison},
        {"profile", manifest.profile}, {"appId", manifest.id}, {"browserStorage", "persistent"}});

    HostInfo identity;
    identity.name = host;
    identity.browser_version = browser_version;
    identity.native_cancellation = true;
    std::unique_ptr<Services> services;
    if (!options.comparison) services = std::make_unique<Services>(ServiceOptions{
        manifest, std::filesystem::absolute(options.manifest).parent_path(), data, std::move(identity), {}});
    const auto profile = options.user_data.empty() ? data / L"browser" / L"cef" : std::filesystem::absolute(options.user_data);
    std::filesystem::create_directories(profile);
    CefSettings settings;
    settings.command_line_args_disabled = true;
    settings.remote_debugging_port = static_cast<int>(options.debug_port);
    CefString(&settings.root_cache_path) = profile.native();
    // The global CEF context owns Default even when its cache is unspecified.
    const auto browser_profile = profile / (options.comparison ? L"default" : L"application");
    if (options.comparison) CefString(&settings.cache_path) = browser_profile.native();
    CefString(&settings.log_file) = (data / L"logs" / (session + L"-chromium.log")).native();
    std::jthread shutdown_watchdog;
    CefRefPtr<BrowserApp> app = new BrowserApp(instance, show, options, std::move(url), services.get(), browser_profile, shutdown_watchdog, log);
    if (!CefInitialize(arguments, settings, app, sandbox_info)) return CefGetExitCode();
    if (options.doctor) {
        const nlohmann::json result{{"host", host}, {"hostVersion", "0.1.0"}, {"browserVersion", browser_version},
            {"runtimeKind", "cef"}, {"platform", "windows"}, {"architecture", "x64"},
            {"gpuQualified", false}, {"browserStorage", "persistent"}};
        std::cout << result.dump() << '\n';
        log.event("runtime.doctor", result);
    } else {
        CefRunMessageLoop();
    }
    const auto exit_code = options.doctor ? 0 : app->exit_code();
    if (services) services->workers.join();
    app = nullptr;
    CefShutdown();
    shutdown_watchdog.request_stop();
    log.event("browser.exited", {{"host", host}, {"cefShutdownReturned", true}});
    log.event("host.exit", {{"code", exit_code}, {"cefShutdownReturned", true}, {"browserStorage", "persistent"},
        {"pendingRequests", services ? services->active.load() : 0},
        {"activeCancellations", services ? services->cancellations.active_count() : 0}, {"forced", false}});
    return exit_code;
}

} // namespace

// Both CEF entry points require the sandbox object owned by the vendor bootstrap.
CEF_BOOTSTRAP_EXPORT int RunWinMain(HINSTANCE instance, LPWSTR, int show, void* sandbox_info, cef_version_info_t*) {
    try {
        return run(instance, show, sandbox_info);
    } catch (const std::exception& error) {
        const auto text = nlohmann::json{{"event", "host.fatal"}, {"host", "exo-cef"}, {"error", error.what()}}.dump();
        std::cerr << text << '\n';
        OutputDebugStringW(exo::runtime::windows::wide(text).c_str());
        return 70;
    }
}
