#include <windows.h>

#include "include/cef_app.h"
#include "include/cef_browser.h"
#include "include/cef_client.h"
#include "include/cef_context_menu_handler.h"
#include "include/cef_download_handler.h"
#include "include/cef_permission_handler.h"
#include "include/cef_sandbox_win.h"
#include "include/cef_version.h"

#include "host_support.hpp"

namespace {

using namespace exo::runtime;
using namespace exo::runtime::windows;

class ComparisonClient final : public CefClient, public CefLifeSpanHandler,
                               public CefRequestHandler, public CefPermissionHandler,
                               public CefLoadHandler, public CefContextMenuHandler,
                               public CefDownloadHandler {
public:
    ComparisonClient(LaunchOptions options, Log& log) : options_(std::move(options)), log_(log), origin_(url_origin(options_.url)) {}

    CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
    CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
    CefRefPtr<CefPermissionHandler> GetPermissionHandler() override { return this; }
    CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
    CefRefPtr<CefContextMenuHandler> GetContextMenuHandler() override { return this; }
    CefRefPtr<CefDownloadHandler> GetDownloadHandler() override { return this; }

    void create_window(HINSTANCE instance, int show) {
        WNDCLASSEXW type{sizeof(WNDCLASSEXW)};
        type.hInstance = instance;
        type.lpfnWndProc = window_proc;
        type.lpszClassName = L"ExoJSCefComparison";
        type.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        if (!RegisterClassExW(&type)) throw std::runtime_error("Cannot register CEF comparison window");
        const auto dpi = static_cast<int>(GetDpiForSystem());
        RECT bounds{0, 0, MulDiv(1280, dpi, 96), MulDiv(720, dpi, 96)};
        if (!AdjustWindowRectExForDpi(&bounds, WS_OVERLAPPEDWINDOW, FALSE, 0, static_cast<UINT>(dpi))) {
            throw std::runtime_error("Cannot calculate CEF comparison window bounds");
        }
        window_ = CreateWindowExW(0, type.lpszClassName, L"ExoJS CEF comparison", WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT, CW_USEDEFAULT, bounds.right - bounds.left, bounds.bottom - bounds.top,
            nullptr, nullptr, instance, this);
        if (!window_) throw std::runtime_error("Cannot create CEF comparison window");
        ShowWindow(window_, show);
        if (options_.exit_after_ms) SetTimer(window_, 1, options_.exit_after_ms, nullptr);
        GetClientRect(window_, &bounds);
        CefWindowInfo window_info;
        window_info.SetAsChild(window_, CefRect(0, 0, bounds.right, bounds.bottom));
        window_info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;
        CefBrowserSettings settings;
        if (!CefBrowserHost::CreateBrowser(window_info, this, options_.url, settings, nullptr, nullptr)) {
            throw std::runtime_error("Cannot create windowed CEF browser");
        }
    }

    void OnAfterCreated(CefRefPtr<CefBrowser> browser) override {
        if (browser->IsPopup()) return;
        browser_ = browser;
        log_.event("browser.controller", {{"host", "cef-comparison"}, {"browserPid", GetCurrentProcessId()}});
        if (closing_) browser_->GetHost()->CloseBrowser(true);
        else if (options_.devtools) {
            CefWindowInfo window_info;
            window_info.SetAsPopup(window_, "CEF comparison DevTools");
            CefBrowserSettings settings;
            browser_->GetHost()->ShowDevTools(window_info, nullptr, settings, CefPoint());
        }
    }

    bool OnBeforePopup(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, int, const CefString&, const CefString&,
                       CefLifeSpanHandler::WindowOpenDisposition, bool, const CefPopupFeatures&, CefWindowInfo&,
                       CefRefPtr<CefClient>&, CefBrowserSettings&, CefRefPtr<CefDictionaryValue>&, bool*) override {
        return true;
    }

    void OnBeforeClose(CefRefPtr<CefBrowser> browser) override {
        if (!browser_ || browser->GetIdentifier() != browser_->GetIdentifier()) return;
        browser_ = nullptr;
        log_.event("browser.closed", {{"host", "cef-comparison"}});
        if (window_) DestroyWindow(window_);
        CefQuitMessageLoop();
    }

    bool OnBeforeBrowse(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame>, CefRefPtr<CefRequest> request, bool, bool) override {
        if (browser->IsPopup()) return false;
        try {
            return url_origin(request->GetURL().ToString()) != origin_;
        } catch (...) {
            return true;
        }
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

    void OnLoadEnd(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int status) override {
        if (!browser->IsPopup() && frame->IsMain()) {
            log_.event("page.navigation", {{"success", status < 400}, {"httpStatus", status}});
            if (status >= 400) close(true);
        }
    }

    void OnLoadError(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, ErrorCode error,
                     const CefString&, const CefString&) override {
        if (!browser->IsPopup() && frame->IsMain() && error != ERR_ABORTED) {
            log_.event("page.navigation", {{"success", false}, {"error", static_cast<int>(error)}});
            close(true);
        }
    }

    void OnRenderProcessTerminated(CefRefPtr<CefBrowser>, TerminationStatus status, int error_code, const CefString&) override {
        log_.event("browser.process-failed", {{"status", static_cast<int>(status)}, {"errorCode", error_code}});
        close(true);
    }

    int exit_code() const { return exit_code_; }

private:
    void close(bool failure) {
        closing_ = true;
        if (failure) exit_code_ = 70;
        if (browser_) {
            browser_->GetHost()->CloseDevTools();
            browser_->GetHost()->CloseBrowser(true);
        }
    }

    static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        auto* self = reinterpret_cast<ComparisonClient*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (message == WM_NCCREATE) {
            self = static_cast<ComparisonClient*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
            self->window_ = window;
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        }
        if (!self) return DefWindowProcW(window, message, wparam, lparam);
        switch (message) {
        case WM_CLOSE:
            self->closing_ = true;
            if (!self->browser_) return 0;
            self->browser_->GetHost()->CloseDevTools();
            // CEF sends WM_CLOSE again after unload handling completes. The
            // parent must then be destroyed before OnBeforeClose can finish.
            if (!self->browser_->GetHost()->TryCloseBrowser()) return 0;
            break;
        case WM_TIMER:
            self->close(false);
            return 0;
        case WM_SIZE:
            if (self->browser_) {
                RECT bounds{};
                GetClientRect(window, &bounds);
                SetWindowPos(self->browser_->GetHost()->GetWindowHandle(), nullptr, 0, 0, bounds.right, bounds.bottom,
                    SWP_NOZORDER | SWP_NOACTIVATE);
            }
            return 0;
        case WM_DPICHANGED: {
            const auto* bounds = reinterpret_cast<const RECT*>(lparam);
            SetWindowPos(window, nullptr, bounds->left, bounds->top, bounds->right - bounds->left,
                bounds->bottom - bounds->top, SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_SETFOCUS:
            if (self->browser_) self->browser_->GetHost()->SetFocus(true);
            return 0;
        case WM_DESTROY:
            self->window_ = nullptr;
            return 0;
        default:
            break;
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    LaunchOptions options_;
    Log& log_;
    std::string origin_;
    HWND window_ = nullptr;
    CefRefPtr<CefBrowser> browser_;
    bool closing_ = false;
    int exit_code_ = 0;
    IMPLEMENT_REFCOUNTING(ComparisonClient);
};

class ComparisonApp final : public CefApp, public CefBrowserProcessHandler {
public:
    ComparisonApp(HINSTANCE instance, int show, LaunchOptions options, Log& log)
        : instance_(instance), show_(show), options_(std::move(options)), log_(log) {}

    CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }

    void OnBeforeCommandLineProcessing(const CefString& process_type, CefRefPtr<CefCommandLine> command_line) override {
        if (!process_type.empty()) return;
        if (options_.debug_port) command_line->AppendSwitchWithValue("remote-debugging-address", "127.0.0.1");
        if (options_.gpu_diagnostics) command_line->AppendSwitch("enable-webgpu-developer-features");
    }

    void OnContextInitialized() override {
        try {
            client_ = new ComparisonClient(options_, log_);
            client_->create_window(instance_, show_);
        } catch (const std::exception& error) {
            failed_ = true;
            log_.event("host.start-failed", {{"error", error.what()}});
            CefQuitMessageLoop();
        }
    }

    int exit_code() const { return failed_ ? 70 : (client_ ? client_->exit_code() : 70); }
    void release_client() { client_ = nullptr; }

private:
    HINSTANCE instance_;
    int show_;
    LaunchOptions options_;
    Log& log_;
    CefRefPtr<ComparisonClient> client_;
    bool failed_ = false;
    IMPLEMENT_REFCOUNTING(ComparisonApp);
};

int run_comparison(HINSTANCE instance, int show, void* sandbox_info) {
    if (!sandbox_info) return 78;
    CefMainArgs arguments(instance);
    const auto subprocess_exit = CefExecuteProcess(arguments, nullptr, sandbox_info);
    if (subprocess_exit >= 0) return subprocess_exit;
    const auto started = std::chrono::steady_clock::now();
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    const auto options = parse_options();
    if (options.version) {
        std::cout << nlohmann::json{{"host", "cef-comparison"}, {"cefVersion", CEF_VERSION}}.dump() << '\n';
        return 0;
    }
    if (!is_loopback_development_url(options.url)) throw std::invalid_argument("CEF comparison requires an explicit loopback --url");
    if (options.doctor || !options.profile.empty()) throw std::invalid_argument("CEF comparison has only a development comparison profile");
    const auto data = local_data_directory("org.exojs.runtime.cef-comparison");
    const auto session = session_name();
    const auto log_path = options.log_file.empty() ? data / L"logs" / (session + L".jsonl") : std::filesystem::absolute(options.log_file);
    Log log(log_path, started);
    log.event("host.start", {{"host", "cef-comparison"}, {"cefVersion", CEF_VERSION},
        {"gpuDiagnostics", options.gpu_diagnostics}, {"debugPort", options.debug_port}, {"presentation", "windowed-alloy"},
        {"nativeServices", false}, {"profile", "comparison"}, {"browserStorage", "persistent"}});
    const auto profile = options.user_data.empty() ? data / L"browser" / L"profile" : std::filesystem::absolute(options.user_data);
    std::filesystem::create_directories(profile);
    CefSettings settings;
    settings.command_line_args_disabled = true;
    settings.remote_debugging_port = static_cast<int>(options.debug_port);
    CefString(&settings.root_cache_path) = profile.native();
    CefString(&settings.cache_path) = (profile / L"default").native();
    CefString(&settings.log_file) = (data / L"logs" / (session + L"-chromium.log")).native();
    CefRefPtr<ComparisonApp> app = new ComparisonApp(instance, show, options, log);
    if (!CefInitialize(arguments, settings, app, sandbox_info)) return CefGetExitCode();
    CefRunMessageLoop();
    const auto exit_code = app->exit_code();
    app->release_client();
    app = nullptr;
    CefShutdown();
    log.event("host.exit", {{"code", exit_code}, {"cefShutdownReturned", true}, {"browserStorage", "persistent"}});
    return exit_code;
}

} // namespace

// CEF M138+ requires the official sandbox bootstrap executable to load this
// DLL. The supplied sandbox object is forwarded to both initialization calls.
CEF_BOOTSTRAP_EXPORT int RunWinMain(HINSTANCE instance, LPWSTR, int show, void* sandbox_info, cef_version_info_t*) {
    try {
        return run_comparison(instance, show, sandbox_info);
    } catch (const std::exception& error) {
        const auto text = nlohmann::json{{"event", "host.fatal"}, {"host", "cef-comparison"}, {"error", error.what()}}.dump();
        std::cerr << text << '\n';
        OutputDebugStringW(exo::runtime::windows::wide(text).c_str());
        return 70;
    }
}
