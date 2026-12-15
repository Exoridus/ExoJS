#include <windows.h>
#include <objbase.h>
#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>
#include <wrl.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cctype>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <utility>

#include "body_stream.hpp"
#include "cancellation.hpp"
#include "host_support.hpp"
#include "lifecycle.hpp"
#include "work_queue.hpp"

#ifndef EXO_RUNTIME_SOURCE_REVISION
#define EXO_RUNTIME_SOURCE_REVISION "unknown"
#endif

namespace exo::runtime::windows {

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;
using Clock = std::chrono::steady_clock;

namespace {

constexpr UINT completion_message = WM_APP + 7;
constexpr UINT close_message = WM_APP + 8;
constexpr UINT_PTR lifecycle_timer = 1;
constexpr std::size_t maximum_pending_requests = 32;

std::string lowercase(std::string value) {
    std::transform(value.begin(), value.end(), value.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return value;
}

struct WorkResult {
    std::uint64_t id;
    Request request;
    Response response;
    std::optional<ControlRequest> control;
};

struct CompletionQueue {
    std::mutex mutex;
    std::deque<WorkResult> results;
    HWND window = nullptr;

    void post(WorkResult result) {
        std::lock_guard lock(mutex);
        results.push_back(std::move(result));
        if (window) PostMessageW(window, completion_message, 0, 0);
    }

    std::deque<WorkResult> take() {
        std::lock_guard lock(mutex);
        std::deque<WorkResult> result;
        result.swap(results);
        return result;
    }
};

struct PendingRequest {
    ComPtr<ICoreWebView2WebResourceRequestedEventArgs> args;
    ComPtr<ICoreWebView2Deferral> deferral;
    std::shared_ptr<RequestCancellation> cancellation;
};

std::string cancellation_id(const Request& request) {
    const auto found = request.headers.find("x-exo-request-id");
    if (found == request.headers.end()) return {};
    const auto& id = found->second;
    validate_request_id(id);
    return id;
}

class MarshaledBody {
public:
    explicit MarshaledBody(IStream* source) {
        if (source) require_hr(CoMarshalInterThreadInterfaceInStream(IID_IStream, source, &stream_), "Marshal request content");
    }
    ~MarshaledBody() {
        if (stream_) CoReleaseMarshalData(stream_.Get());
    }
    ComPtr<IStream> consume() {
        ComPtr<IStream> result;
        if (stream_) require_hr(CoGetInterfaceAndReleaseStream(stream_.Detach(), IID_PPV_ARGS(&result)), "Unmarshal request content");
        return result;
    }
private:
    ComPtr<IStream> stream_;
};

void clear_browser_environment_overrides() {
    // The host owns its launch profile. Ambient developer switches must not
    // accidentally expose a packaged application's debugger or change runtime.
    constexpr const wchar_t* names[] = {
        L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
        L"WEBVIEW2_USER_DATA_FOLDER", L"WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
        L"WEBVIEW2_RELEASE_CHANNELS", L"WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER", L"WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER"
    };
    for (const auto* name : names) SetEnvironmentVariableW(name, nullptr);
}

void read_request_body(Request& request, IStream* stream, std::stop_token stop) {
    if (!stream) return;
    std::array<std::byte, 65536> buffer{};
    for (;;) {
        if (stop.stop_requested()) throw Error(499, "cancelled", "Application is closing");
        ULONG read = 0;
        require_hr(stream->Read(buffer.data(), static_cast<ULONG>(buffer.size()), &read), "Read native request body");
        if (read > buffer.size() || request.body.size() + read > max_write_bytes) {
            throw Error(413, "body-too-large", "Native requests are limited to 4 MiB");
        }
        request.body.insert(request.body.end(), buffer.begin(), buffer.begin() + read);
        if (!read) break;
    }
}

} // namespace

class RuntimeHost final : public std::enable_shared_from_this<RuntimeHost> {
public:
    RuntimeHost(LaunchOptions options, Manifest manifest, std::filesystem::path app,
                std::filesystem::path data, std::filesystem::path profile, Log& log)
        : options_(std::move(options)), manifest_(std::move(manifest)), app_directory_(std::move(app)),
          data_directory_(std::move(data)), browser_profile_(std::move(profile)), log_(log),
          completions_(std::make_shared<CompletionQueue>()), workers_(std::make_unique<WorkQueue>()) {
        trusted_origin_ = options_.url.empty() ? std::string(application_origin) : url_origin(options_.url);
    }

    ~RuntimeHost() {
        workers_->close();
        {
            std::lock_guard lock(completions_->mutex);
            completions_->window = nullptr;
        }
        if (environment5_ && exited_registered_) environment5_->remove_BrowserProcessExited(exited_token_);
    }

    void create_window(HINSTANCE instance, int show) {
        WNDCLASSEXW type{sizeof(WNDCLASSEXW)};
        type.hInstance = instance;
        type.lpfnWndProc = window_proc;
        type.lpszClassName = L"ExoJSNativeRuntime";
        type.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        type.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(101));
        if (!type.hIcon) type.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
        type.hIconSm = type.hIcon;
        if (!RegisterClassExW(&type)) throw std::runtime_error("Cannot register application window");

        const auto dpi = static_cast<int>(GetDpiForSystem());
        RECT bounds{0, 0, MulDiv(manifest_.window.width, dpi, 96), MulDiv(manifest_.window.height, dpi, 96)};
        if (!AdjustWindowRectExForDpi(&bounds, WS_OVERLAPPEDWINDOW, FALSE, 0, static_cast<UINT>(dpi))) {
            throw std::runtime_error("Cannot calculate application window bounds");
        }
        window_ = CreateWindowExW(0, type.lpszClassName, wide(manifest_.name).c_str(), WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT, CW_USEDEFAULT, bounds.right - bounds.left, bounds.bottom - bounds.top,
            nullptr, nullptr, instance, this);
        if (!window_) throw std::runtime_error("Cannot create application window");
        {
            std::lock_guard lock(completions_->mutex);
            completions_->window = window_;
        }
        if (!SetTimer(window_, lifecycle_timer, 50, nullptr)) throw std::runtime_error("Cannot start lifecycle timer");
        ShowWindow(window_, show);
        UpdateWindow(window_);
        if (manifest_.window.fullscreen) set_fullscreen(true);
    }

    void start() {
        clear_browser_environment_overrides();
        auto environment_options = Make<CoreWebView2EnvironmentOptions>();
        require_hr(environment_options->put_ExclusiveUserDataFolderAccess(TRUE), "Isolate browser profile");
        require_hr(environment_options->put_TargetCompatibleBrowserVersion(CORE_WEBVIEW_TARGET_PRODUCT_VERSION), "Set runtime minimum");
        std::wstring arguments;
        if (options_.debug_port) {
            arguments = L"--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + std::to_wstring(options_.debug_port);
        }
        if (options_.gpu_diagnostics) arguments += L" --enable-webgpu-developer-features";
        if (!arguments.empty()) require_hr(environment_options->put_AdditionalBrowserArguments(arguments.c_str()), "Configure development diagnostics");
        const auto runtime = runtime_directory();
        initializing_ = true;
        deadlines_.begin_startup(Clock::now());
        const auto weak = weak_from_this();
        const auto result = CreateCoreWebView2EnvironmentWithOptions(
            runtime.empty() ? nullptr : runtime.c_str(), browser_profile_.c_str(), environment_options.Get(),
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
                [weak](HRESULT status, ICoreWebView2Environment* environment) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        try {
                            require_hr(status, "Initialize WebView2 runtime");
                            if (!environment) throw std::runtime_error("WebView2 returned no environment");
                            self->environment_ready(environment);
                        } catch (const std::exception& error) {
                            self->initializing_ = false;
                            self->fail("browser.environment-failed", error.what());
                        }
                    }
                    return S_OK;
                }).Get());
        if (FAILED(result)) {
            initializing_ = false;
            require_hr(result, "Create WebView2 environment");
        }
    }

    int exit_code() const { return exit_code_; }

    void start_failed(std::string_view message) {
        initializing_ = false;
        fail("host.start-failed", message);
    }

    void final_report() {
        log_.event("host.exit", {{"code", exit_code_}, {"pendingRequests", pending_.size()},
            {"activeNativeRequests", cancellations_.active_count()},
            {"browserExitObserved", browser_exited_}, {"browserStorage", "persistent"}});
    }

private:
    std::filesystem::path runtime_directory() const {
        if (manifest_.distribution == "evergreen") return {};
        const auto root = app_directory_ / wide(validate_relative_path(manifest_.runtime_path));
        if (!std::filesystem::is_regular_file(root / L"msedgewebview2.exe")) {
            throw std::runtime_error("Bundled Fixed Version runtime is missing msedgewebview2.exe");
        }
        if (root.native().starts_with(L"\\\\")) throw std::runtime_error("Fixed Version runtime cannot run from a UNC path");
        return root;
    }

    void environment_ready(ICoreWebView2Environment* environment) {
        environment_created_ = true;
        environment_ = environment;
        require_hr(environment_.As(&environment5_), "Browser process lifecycle API");
        const auto weak = weak_from_this();
        require_hr(environment5_->add_BrowserProcessExited(
            Callback<ICoreWebView2BrowserProcessExitedEventHandler>(
                [weak](ICoreWebView2Environment*, ICoreWebView2BrowserProcessExitedEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        UINT32 process = 0;
                        args->get_BrowserProcessId(&process);
                        self->browser_exited_ = true;
                        self->log_.event("browser.exited", {{"browserPid", process}});
                        if (!self->closing_) self->fail("browser.unexpected-exit", "Browser process exited");
                        self->tick();
                    }
                    return S_OK;
                }).Get(), &exited_token_), "Observe browser process exit");
        exited_registered_ = true;
        CoString version;
        require_hr(environment_->get_BrowserVersionString(version.address()), "Read browser runtime version");
        browser_version_ = version.string();
        log_.event("browser.environment", {{"browserVersion", browser_version_}, {"runtimeKind", manifest_.distribution}});

        // Discover the owned browser before controller creation when possible.
        // This permits cleanup even if controller initialization later stalls.
        ComPtr<ICoreWebView2Environment8> process_environment;
        require_hr(environment_.As(&process_environment), "Browser process inventory API");
        ComPtr<ICoreWebView2ProcessInfoCollection> processes;
        require_hr(process_environment->GetProcessInfos(&processes), "Read browser process inventory");
        UINT process_count = 0;
        require_hr(processes->get_Count(&process_count), "Read browser process count");
        empty_process_inventory_ = process_count == 0;
        for (UINT index = 0; index < process_count; ++index) {
            ComPtr<ICoreWebView2ProcessInfo> process;
            require_hr(processes->GetValueAtIndex(index, &process), "Read browser process information");
            COREWEBVIEW2_PROCESS_KIND kind = COREWEBVIEW2_PROCESS_KIND_UTILITY;
            require_hr(process->get_Kind(&kind), "Read browser process kind");
            if (kind == COREWEBVIEW2_PROCESS_KIND_BROWSER) {
                INT32 id = 0;
                require_hr(process->get_ProcessId(&id), "Read browser process identity");
                if (id > 0) capture_browser_process(static_cast<UINT32>(id));
                break;
            }
        }

        HostInfo info;
        info.browser_version = browser_version_;
        info.native_cancellation = true;
        service_ = std::make_shared<ResourceService>(ServiceOptions{
            manifest_, app_directory_, data_directory_, info, options_.url.empty() ? "" : trusted_origin_});
        if (closing_) {
            initializing_ = false;
            close_browser();
            return;
        }
        controller_requested_ = true;
        require_hr(environment_->CreateCoreWebView2Controller(window_,
            Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                [weak](HRESULT status, ICoreWebView2Controller* controller) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        self->initializing_ = false;
                        try {
                            require_hr(status, "Create WebView2 controller");
                            if (!controller) throw std::runtime_error("WebView2 returned no controller");
                            self->controller_ = controller;
                            if (self->closing_) self->close_browser();
                            else self->controller_ready();
                        } catch (const std::exception& error) {
                            self->fail("browser.controller-failed", error.what());
                        }
                    } else if (controller) {
                        controller->Close();
                    }
                    return S_OK;
                }).Get()), "Create browser controller");
    }

    void capture_browser_process(UINT32 process) {
        if (browser_process_ && GetProcessId(browser_process_.get()) == process) return;
        browser_process_.reset(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, FALSE, process));
        if (!browser_process_) throw std::runtime_error("Cannot observe owned browser process");
        if (manifest_.distribution == "fixed") {
            std::wstring loaded(32768, L'\0');
            DWORD length = static_cast<DWORD>(loaded.size());
            if (!QueryFullProcessImageNameW(browser_process_.get(), 0, loaded.data(), &length)) {
                throw std::runtime_error("Cannot verify the browser runtime executable");
            }
            loaded.resize(length);
            const auto expected = std::filesystem::canonical(runtime_directory() / L"msedgewebview2.exe");
            const auto actual = std::filesystem::canonical(std::filesystem::path(loaded));
            if (_wcsicmp(expected.c_str(), actual.c_str()) != 0) {
                throw std::runtime_error("A system policy replaced the requested bundled browser runtime");
            }
        }
    }

    void controller_ready() {
        require_hr(controller_->get_CoreWebView2(&webview_), "Get browser view");
        require_hr(webview_.As(&webview22_), "Worker-aware resource interception API");
        UINT32 process = 0;
        require_hr(webview_->get_BrowserProcessId(&process), "Read browser process identity");
        capture_browser_process(process);
        log_.event("browser.controller", {{"browserPid", process}});

        ComPtr<ICoreWebView2Settings> settings;
        require_hr(webview_->get_Settings(&settings), "Get browser settings");
        const bool development_tools = manifest_.profile != "release";
        require_hr(settings->put_IsScriptEnabled(TRUE), "Enable application scripts");
        require_hr(settings->put_IsWebMessageEnabled(FALSE), "Disable unused web message bridge");
        require_hr(settings->put_AreHostObjectsAllowed(FALSE), "Disable native host objects");
        require_hr(settings->put_AreDevToolsEnabled(development_tools), "Set developer tools policy");
        require_hr(settings->put_AreDefaultContextMenusEnabled(development_tools), "Set context menu policy");
        require_hr(settings->put_AreDefaultScriptDialogsEnabled(FALSE), "Disable native script dialogs");
        require_hr(settings->put_IsStatusBarEnabled(FALSE), "Disable browser status UI");
        require_hr(settings->put_IsZoomControlEnabled(FALSE), "Disable browser zoom accelerator");
        require_hr(settings->put_IsBuiltInErrorPageEnabled(FALSE), "Use structured startup errors");
        ComPtr<ICoreWebView2Settings6> settings6;
        require_hr(settings.As(&settings6), "Current browser settings API");
        require_hr(settings6->put_AreBrowserAcceleratorKeysEnabled(development_tools), "Set browser accelerator policy");
        require_hr(settings6->put_IsGeneralAutofillEnabled(FALSE), "Disable browser autofill");
        require_hr(settings6->put_IsPasswordAutosaveEnabled(FALSE), "Disable password storage");
        require_hr(settings6->put_IsPinchZoomEnabled(FALSE), "Disable browser pinch zoom");
        require_hr(settings6->put_IsSwipeNavigationEnabled(FALSE), "Disable browser swipe navigation");
        ComPtr<ICoreWebView2Controller3> controller3;
        require_hr(controller_.As(&controller3), "High-DPI controller API");
        require_hr(controller3->put_ShouldDetectMonitorScaleChanges(TRUE), "Detect monitor DPI changes");
        require_hr(controller3->put_BoundsMode(COREWEBVIEW2_BOUNDS_MODE_USE_RAW_PIXELS), "Use native client pixel bounds");

        register_events();
        require_hr(webview22_->AddWebResourceRequestedFilterWithRequestSourceKinds(
            L"https://app.exo.invalid/*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL), "Intercept application resources and workers");
        resize();
        const auto script = wide(bootstrap_script(trusted_origin_));
        const auto weak = weak_from_this();
        require_hr(webview_->AddScriptToExecuteOnDocumentCreated(script.c_str(),
            Callback<ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>(
                [weak](HRESULT status, LPCWSTR) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        if (self->closing_) return S_OK;
                        try {
                            require_hr(status, "Install capability bootstrap");
                            const auto url = self->options_.url.empty()
                                ? std::string(application_origin) + "/" + self->manifest_.entry : self->options_.url;
                            require_hr(self->webview_->Navigate(wide(url).c_str()), "Navigate to application entry");
                            if (self->options_.devtools) require_hr(self->webview_->OpenDevToolsWindow(), "Open developer tools");
                            self->deadlines_.startup_complete();
                        } catch (const std::exception& error) {
                            self->fail("page.start-failed", error.what());
                        }
                    }
                    return S_OK;
                }).Get()), "Install capability bootstrap");
    }

    bool navigation_allowed(LPCWSTR uri) const {
        try {
            return url_origin(utf8(uri ? uri : L"")) == trusted_origin_;
        } catch (...) {
            return false;
        }
    }

    void register_events() {
        const auto weak = weak_from_this();
        // Controller::Close is the final ownership barrier. Removing an unused
        // zero token during partial initialization is harmless (E_INVALIDARG).
        events_registered_ = true;
        require_hr(webview_->add_NavigationStarting(
            Callback<ICoreWebView2NavigationStartingEventHandler>(
                [weak](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        if (self->closing_) {
                            args->put_Cancel(TRUE);
                            return S_OK;
                        }
                        try {
                            CoString uri;
                            UINT64 navigation = 0;
                            require_hr(args->get_NavigationId(&navigation), "Read navigation identity");
                            if (FAILED(args->get_Uri(uri.address())) || !self->navigation_allowed(uri.get())) {
                                require_hr(args->put_Cancel(TRUE), "Cancel untrusted navigation");
                                if (self->denied_navigations_.size() >= 128 && !self->denied_navigations_.contains(navigation)) {
                                    throw std::runtime_error("Too many pending denied navigations");
                                }
                                self->denied_navigations_.insert(navigation);
                                self->log_.event("navigation.denied", {{"navigationId", navigation}});
                            }
                        } catch (const std::exception& error) {
                            args->put_Cancel(TRUE);
                            self->fail("navigation.policy-failed", error.what());
                        }
                    } else args->put_Cancel(TRUE);
                    return S_OK;
                }).Get(), &navigation_token_), "Restrict application navigation");
        require_hr(webview_->add_FrameNavigationStarting(
            Callback<ICoreWebView2NavigationStartingEventHandler>(
                [weak](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        CoString uri;
                        if (FAILED(args->get_Uri(uri.address())) || !self->navigation_allowed(uri.get())) args->put_Cancel(TRUE);
                    } else args->put_Cancel(TRUE);
                    return S_OK;
                }).Get(), &frame_navigation_token_), "Restrict frame navigation");
        require_hr(webview_->add_NewWindowRequested(
            Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                    return args->put_Handled(TRUE);
                }).Get(), &new_window_token_), "Disable unapproved windows");
        require_hr(webview_->add_PermissionRequested(
            Callback<ICoreWebView2PermissionRequestedEventHandler>(
                [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
                    return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
                }).Get(), &permission_token_), "Deny undeclared browser permissions");
        require_hr(webview_->add_WebResourceRequested(
            Callback<ICoreWebView2WebResourceRequestedEventHandler>(
                [weak](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) return self->resource_requested(args);
                    return E_ABORT;
                }).Get(), &resource_token_), "Register native resource service");
        require_hr(webview_->add_NavigationCompleted(
            Callback<ICoreWebView2NavigationCompletedEventHandler>(
                [weak](ICoreWebView2* view, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        if (self->closing_) return S_OK;
                        try {
                            BOOL success = FALSE;
                            UINT64 navigation = 0;
                            COREWEBVIEW2_WEB_ERROR_STATUS error = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                            require_hr(args->get_IsSuccess(&success), "Read navigation outcome");
                            require_hr(args->get_WebErrorStatus(&error), "Read navigation error");
                            require_hr(args->get_NavigationId(&navigation), "Read completed navigation identity");
                            const bool denied = self->denied_navigations_.erase(navigation) != 0;
                            CoString source;
                            require_hr(view->get_Source(source.address()), "Read current document origin");
                            const bool trusted = self->navigation_allowed(source.get());
                            // Cancelling a forbidden destination intentionally
                            // produces OPERATION_CANCELED while retaining the
                            // previous document. Suppress only our own matched
                            // cancellation after a trusted document loaded.
                            const bool policy_cancelled = !success && denied && trusted && self->trusted_document_loaded_ &&
                                error == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
                            self->log_.event("page.navigation", {{"success", success != FALSE}, {"error", static_cast<int>(error)},
                                {"navigationId", navigation}, {"policyCancelled", policy_cancelled}});
                            if (success && trusted) self->trusted_document_loaded_ = true;
                            if ((!success && !policy_cancelled) || (success && !trusted)) {
                                if (!self->closing_) self->fail("page.navigation-failed", "Application entry did not load");
                            }
                        } catch (const std::exception& error) {
                            self->fail("page.navigation-observation-failed", error.what());
                        }
                    }
                    return S_OK;
                }).Get(), &navigation_completed_token_), "Observe application entry loading");
        require_hr(webview_->add_ProcessFailed(
            Callback<ICoreWebView2ProcessFailedEventHandler>(
                [weak](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        COREWEBVIEW2_PROCESS_FAILED_KIND kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
                        args->get_ProcessFailedKind(&kind);
                        self->log_.event("browser.process-failed", {{"kind", static_cast<int>(kind)}});
                        if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED ||
                            kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED ||
                            kind == COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED) {
                            self->fail("browser.fatal-process-failure", "Application browser process failed");
                        }
                    }
                    return S_OK;
                }).Get(), &process_failed_token_), "Observe browser process failures");
        require_hr(webview_->add_ContainsFullScreenElementChanged(
            Callback<ICoreWebView2ContainsFullScreenElementChangedEventHandler>(
                [weak](ICoreWebView2* view, IUnknown*) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        try {
                            BOOL fullscreen = FALSE;
                            require_hr(view->get_ContainsFullScreenElement(&fullscreen), "Read DOM fullscreen state");
                            if (self->manifest_.allow_fullscreen) self->set_fullscreen(fullscreen != FALSE);
                            else if (fullscreen) view->ExecuteScript(L"document.exitFullscreen().catch(() => {})", nullptr);
                        } catch (const std::exception& error) {
                            self->fail("window.fullscreen-failed", error.what());
                        }
                    }
                    return S_OK;
                }).Get(), &fullscreen_token_), "Observe DOM fullscreen changes");
        require_hr(webview22_->add_DownloadStarting(
            Callback<ICoreWebView2DownloadStartingEventHandler>(
                [](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* args) -> HRESULT {
                    return args->put_Cancel(TRUE);
                }).Get(), &download_token_), "Disable browser downloads");
        require_hr(controller_->add_AcceleratorKeyPressed(
            Callback<ICoreWebView2AcceleratorKeyPressedEventHandler>(
                [weak](ICoreWebView2Controller*, ICoreWebView2AcceleratorKeyPressedEventArgs* args) -> HRESULT {
                    if (const auto self = weak.lock()) {
                        try {
                            COREWEBVIEW2_KEY_EVENT_KIND kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP;
                            COREWEBVIEW2_PHYSICAL_KEY_STATUS physical{};
                            UINT key = 0;
                            require_hr(args->get_KeyEventKind(&kind), "Read accelerator kind");
                            require_hr(args->get_PhysicalKeyStatus(&physical), "Read accelerator key state");
                            require_hr(args->get_VirtualKey(&key), "Read accelerator key");
                            if ((kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN) &&
                                !physical.WasKeyDown && self->manifest_.allow_fullscreen &&
                                (key == VK_F11 || (key == VK_RETURN && (GetKeyState(VK_MENU) & 0x8000)))) {
                                args->put_Handled(TRUE);
                                self->set_fullscreen(!self->fullscreen_);
                            }
                        } catch (const std::exception& error) {
                            self->fail("window.accelerator-failed", error.what());
                        }
                    }
                    return S_OK;
                }).Get(), &accelerator_token_), "Register game window keys");
    }

    HRESULT resource_requested(ICoreWebView2WebResourceRequestedEventArgs* args) {
        std::optional<std::uint64_t> dispatched;
        try {
            if (browser_closed_) {
                respond(args, error_response(503, "busy", "Native request queue is closing"));
                return S_OK;
            }
            ComPtr<ICoreWebView2WebResourceRequest> native_request;
            require_hr(args->get_Request(&native_request), "Read browser request");
            CoString uri;
            CoString method;
            require_hr(native_request->get_Uri(uri.address()), "Read request URL");
            require_hr(native_request->get_Method(method.address()), "Read request method");
            Request request{method.string(), uri.string(), {}, {}};
            ComPtr<ICoreWebView2HttpRequestHeaders> headers;
            require_hr(native_request->get_Headers(&headers), "Read request headers");
            ComPtr<ICoreWebView2HttpHeadersCollectionIterator> iterator;
            require_hr(headers->GetIterator(&iterator), "Enumerate request headers");
            BOOL present = FALSE;
            require_hr(iterator->get_HasCurrentHeader(&present), "Read header iterator");
            std::size_t header_bytes = 0;
            while (present) {
                CoString name;
                CoString value;
                require_hr(iterator->GetCurrentHeader(name.address(), value.address()), "Read header");
                auto key = lowercase(name.string());
                auto content = value.string();
                header_bytes += key.size() + content.size();
                if (header_bytes > 32768 || request.headers.size() >= 128) throw Error(431, "headers-too-large", "Too many request headers");
                if (!request.headers.emplace(std::move(key), std::move(content)).second) {
                    throw Error(400, "duplicate-header", "Duplicate request header");
                }
                require_hr(iterator->MoveNext(&present), "Advance header iterator");
            }
            // Validate native endpoint authority before receiving a potentially
            // large body. Static page resources still follow browser semantics.
            const bool privileged = request.url.starts_with(std::string(application_origin) + "/__exo/");
            if (privileged && !service_->trusted_request(request)) {
                respond(args, error_response(403, "untrusted-origin", "Native request origin is not authorized"));
                return S_OK;
            }
            if (request.url == std::string(application_origin) + "/__exo/cancel" && request.method != "OPTIONS") {
                if (request.method != "POST") throw Error(405, "method", "Cancellation requires POST");
                const auto type = request.headers.find("content-type");
                if (type == request.headers.end() || type->second != "application/json") {
                    throw Error(415, "content-type", "Cancellation requires application/json");
                }
                const auto id = cancellation_id(request);
                if (id.empty()) throw Error(400, "request-id", "Cancellation requires a native request identity");
                const bool requested = cancellations_.cancel(id);
                auto response = json_response(200, requested ? R"({"ok":true,"requested":true})" : R"({"ok":true,"requested":false})");
                service_->apply_response_policy(response, request);
                respond(args, std::move(response));
                return S_OK;
            }
            if (pending_.size() >= maximum_pending_requests) throw Error(503, "busy", "Native request queue is full");
            const auto cancellation_key = cancellation_id(request);
            if (!cancellation_key.empty() && !privileged) throw Error(400, "request-id", "Cancellation identities are only valid for native requests");
            auto cancellation = cancellations_.create(cancellation_key, workers_->stop_token());
            ComPtr<IStream> content;
            require_hr(native_request->get_Content(&content), "Read request content stream");
            const auto marshaled = std::make_shared<MarshaledBody>(content.Get());
            PendingRequest pending;
            pending.args = args;
            pending.cancellation = cancellation;
            const auto id = next_request_++;
            pending_.emplace(id, std::move(pending));
            dispatched = id;
            require_hr(args->GetDeferral(&pending_.at(id).deferral), "Defer native request");
            const auto service = service_;
            const auto completions = completions_;
            // A marshaled stream is consumed exactly once, including shutdown.
            const auto accepted = workers_->submit([id, request = std::move(request), marshaled, service, completions, cancellation](std::stop_token) mutable {
                WorkResult result{id, std::move(request), {}, {}};
                const auto stop = cancellation->source.get_token();
                try {
                    auto body = marshaled->consume();
                    if (stop.stop_requested()) throw Error(499, "cancelled", "Application is closing");
                    read_request_body(result.request, body.Get(), stop);
                    if (result.request.url == std::string(application_origin) + "/__exo/control" && result.request.method != "OPTIONS") {
                        if (result.request.method != "POST") throw Error(405, "method", "Controls require POST");
                        if (!service->trusted_request(result.request)) throw Error(403, "untrusted-origin", "Native request origin is not authorized");
                        const auto type = result.request.headers.find("content-type");
                        if (type == result.request.headers.end() || type->second != "application/json") {
                            throw Error(415, "content-type", "Native controls require application/json");
                        }
                        result.control = parse_control(result.request.body);
                        if (result.control->action == ControlRequest::Action::fullscreen && !service->manifest().allow_fullscreen) {
                            throw Error(403, "capability-denied", "Window fullscreen capability is disabled");
                        }
                        result.response = json_response(200, R"({"ok":true})");
                    } else {
                        result.response = service->serve(result.request, stop);
                    }
                } catch (const Error& error) {
                    result.control.reset();
                    result.response = error_response(error.status, error.code, error.what());
                } catch (const std::exception&) {
                    result.control.reset();
                    result.response = error_response(500, "native-error", "Native request failed");
                }
                service->apply_response_policy(result.response, result.request);
                completions->post(std::move(result));
            });
            if (!accepted) {
                auto& failed = pending_.at(id);
                respond(failed.args.Get(), error_response(503, "busy", "Native request queue is full"));
                failed.deferral->Complete();
                pending_.erase(id);
            }
            dispatched.reset();
            return S_OK;
        } catch (const Error& error) {
            try { respond(args, error_response(error.status, error.code, error.what())); } catch (...) {}
            complete_failed_dispatch(dispatched);
            return S_OK;
        } catch (const std::exception& error) {
            log_.event("resource.request-failed", {{"error", error.what()}});
            try { respond(args, error_response(500, "native-error", "Cannot dispatch native request")); } catch (...) {}
            complete_failed_dispatch(dispatched);
            return S_OK;
        }
    }

    void complete_failed_dispatch(std::optional<std::uint64_t> id) {
        if (!id) return;
        const auto found = pending_.find(*id);
        if (found == pending_.end()) return;
        if (found->second.deferral) found->second.deferral->Complete();
        pending_.erase(found);
    }

    void respond(ICoreWebView2WebResourceRequestedEventArgs* args, Response response,
                 std::shared_ptr<RequestCancellation> cancellation = {}) {
        if (!environment_) return;
        std::wstring headers;
        for (const auto& [name, value] : response.headers) {
            if (name.find_first_of("\r\n") != std::string::npos || value.find_first_of("\r\n") != std::string::npos) {
                throw std::runtime_error("Invalid native response header");
            }
            headers += wide(name + ": " + value + "\r\n");
        }
        ComPtr<IStream> stream;
        if (response.length) stream = Make<BodyStream>(response,
            cancellation ? cancellation->source.get_token() : workers_->stop_token(), cancellation);
        ComPtr<ICoreWebView2WebResourceResponse> native;
        require_hr(environment_->CreateWebResourceResponse(stream.Get(), response.status, wide(response.reason).c_str(), headers.c_str(), &native),
            "Create native resource response");
        require_hr(args->put_Response(native.Get()), "Complete native resource response");
    }

    void drain_completions() {
        for (auto& result : completions_->take()) {
            const auto found = pending_.find(result.id);
            if (found == pending_.end()) continue;
            try {
                if (found->second.cancellation->source.stop_requested()) result.control.reset();
                if (result.control && !browser_closed_) {
                    switch (result.control->action) {
                    case ControlRequest::Action::fullscreen:
                        set_fullscreen(result.control->enabled);
                        break;
                    case ControlRequest::Action::quit:
                        PostMessageW(window_, close_message, 0, 0);
                        break;
                    case ControlRequest::Action::shutdown_complete:
                        if (closing_) shutdown_acknowledged_ = Clock::now();
                        break;
                    }
                }
                if (!browser_closed_) respond(found->second.args.Get(), std::move(result.response), found->second.cancellation);
            } catch (const std::exception& error) {
                log_.event("resource.response-failed", {{"error", error.what()}});
            }
            found->second.deferral->Complete();
            pending_.erase(found);
        }
    }

    void fail(std::string_view event, std::string_view message) noexcept {
        // This function is also the exception barrier for native COM callbacks.
        try { log_.event(event, {{"error", message}}); } catch (...) {}
        exit_code_ = 70;
        closing_ = true;
        deadlines_.begin_shutdown(Clock::now());
        try { close_browser(); } catch (...) {}
    }

    void request_close() {
        if (closing_) return;
        closing_ = true;
        close_requested_ = Clock::now();
        deadlines_.begin_shutdown(close_requested_);
        log_.event("host.shutdown-requested");
        if (webview_) {
            // Application cleanup is cooperative and bounded. The engine's
            // existing destroy() remains responsible for its GPU/audio state.
            const auto hr = webview_->ExecuteScript(
                L"window.dispatchEvent(new CustomEvent('exo:shutdown',{detail:{deadlineMs:1500}}))", nullptr);
            if (SUCCEEDED(hr)) return;
        }
        close_browser();
    }

    void close_browser() {
        const bool first_close = !browser_closed_;
        if (first_close) {
            browser_closed_ = true;
            deadlines_.begin_shutdown(Clock::now());
            workers_->close();
        }
        if (webview_ && events_registered_) {
            webview_->remove_WebResourceRequested(resource_token_);
            webview_->remove_NavigationStarting(navigation_token_);
            webview_->remove_FrameNavigationStarting(frame_navigation_token_);
            webview_->remove_NewWindowRequested(new_window_token_);
            webview_->remove_PermissionRequested(permission_token_);
            webview_->remove_NavigationCompleted(navigation_completed_token_);
            webview_->remove_ProcessFailed(process_failed_token_);
            webview_->remove_ContainsFullScreenElementChanged(fullscreen_token_);
            webview22_->remove_DownloadStarting(download_token_);
            controller_->remove_AcceleratorKeyPressed(accelerator_token_);
            events_registered_ = false;
        }
        if (controller_) controller_->Close();
        webview22_.Reset();
        webview_.Reset();
        controller_.Reset();
        if (first_close) log_.event("browser.closed");
    }

    void tick() {
        drain_completions();
        const auto now = Clock::now();
        if (!closing_ && deadlines_.startup_expired(now)) {
            fail("browser.initialization-timeout", "Browser initialization did not complete within 30 seconds");
        }
        if (options_.exit_after_ms && log_.elapsed_ms() >= options_.exit_after_ms && !closing_) request_close();
        if (closing_ && !browser_closed_ && shutdown_acknowledged_ && now - *shutdown_acknowledged_ >= std::chrono::milliseconds(100)) {
            close_browser();
        }
        if (closing_ && !browser_closed_ && now - close_requested_ >= std::chrono::milliseconds(1500)) close_browser();
        if (!closing_) return;
        if (browser_process_ && WaitForSingleObject(browser_process_.get(), 0) == WAIT_OBJECT_0) browser_exited_ = true;
        const bool browser_never_created = !initializing_ &&
            (!environment_created_ || (empty_process_inventory_ && !controller_requested_));
        if (browser_closed_ && !initializing_ && pending_.empty() && (browser_exited_ || browser_never_created)) {
            KillTimer(window_, lifecycle_timer);
            DestroyWindow(window_);
            return;
        }
        // Do not put initialization/pending-request gates ahead of this check:
        // an unresponsive COM IStream cannot honor a cooperative stop token.
        if (deadlines_.shutdown_expired(now)) force_failed_exit();
    }

    [[noreturn]] void force_failed_exit() noexcept {
        bool browser_termination_requested = false;
        if (browser_process_ && WaitForSingleObject(browser_process_.get(), 0) != WAIT_OBJECT_0) {
            // A stored process handle, exclusive browser profile and application
            // instance lock establish ownership. Never enumerate or kill other
            // processes using a reused numeric PID or executable name.
            browser_termination_requested = TerminateProcess(browser_process_.get(), 75) != FALSE;
            if (browser_termination_requested) {
                browser_exited_ = WaitForSingleObject(browser_process_.get(), 250) == WAIT_OBJECT_0;
            }
        }
        try {
            log_.event("host.shutdown-timeout", {{"code", 75}, {"initializing", initializing_},
                {"pendingRequests", pending_.size()}, {"browserHandleKnown", static_cast<bool>(browser_process_)},
                {"browserTerminationRequested", browser_termination_requested}, {"browserExitObserved", browser_exited_},
                {"error", "Shutdown exceeded 10 seconds; forced failure bypasses blocked worker joins"}});
        } catch (...) {}
        // ExitProcess can deadlock on DLL/thread teardown after an irrecoverable
        // COM stall. This is deliberately an abnormal exit, never a successful
        // shutdown claim. Descendant cleanup requires Windows fault testing.
        TerminateProcess(GetCurrentProcess(), 75);
        std::_Exit(75);
    }

    void resize() {
        if (!controller_ || !window_) return;
        RECT bounds{};
        if (GetClientRect(window_, &bounds)) controller_->put_Bounds(bounds);
        controller_->NotifyParentWindowPositionChanged();
    }

    void set_fullscreen(bool value) {
        if (!window_ || fullscreen_ == value) return;
        if (value) {
            placement_.length = sizeof(placement_);
            if (!GetWindowPlacement(window_, &placement_)) throw std::runtime_error("Cannot preserve window placement");
            saved_style_ = GetWindowLongPtrW(window_, GWL_STYLE);
            MONITORINFO monitor{sizeof(MONITORINFO)};
            if (!GetMonitorInfoW(MonitorFromWindow(window_, MONITOR_DEFAULTTONEAREST), &monitor)) {
                throw std::runtime_error("Cannot determine fullscreen monitor");
            }
            SetWindowLongPtrW(window_, GWL_STYLE, saved_style_ & ~static_cast<LONG_PTR>(WS_OVERLAPPEDWINDOW));
            SetWindowPos(window_, HWND_TOP, monitor.rcMonitor.left, monitor.rcMonitor.top,
                monitor.rcMonitor.right - monitor.rcMonitor.left, monitor.rcMonitor.bottom - monitor.rcMonitor.top,
                SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        } else {
            SetWindowLongPtrW(window_, GWL_STYLE, saved_style_);
            SetWindowPlacement(window_, &placement_);
            SetWindowPos(window_, nullptr, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        }
        fullscreen_ = value;
        resize();
        log_.event("window.fullscreen", {{"enabled", value}, {"mode", "borderless"}});
    }

    static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        auto* self = reinterpret_cast<RuntimeHost*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (message == WM_NCCREATE) {
            self = static_cast<RuntimeHost*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
            self->window_ = window;
        }
        if (!self) return DefWindowProcW(window, message, wparam, lparam);
        try {
            switch (message) {
            case WM_CLOSE:
            case close_message:
                self->request_close();
                return 0;
            case completion_message:
                self->drain_completions();
                return 0;
            case WM_TIMER:
                if (wparam == lifecycle_timer) self->tick();
                return 0;
            case WM_SIZE:
                if (self->controller_) self->controller_->put_IsVisible(wparam != SIZE_MINIMIZED);
                self->resize();
                return 0;
            case WM_MOVE:
            case WM_WINDOWPOSCHANGED:
                if (self->controller_) self->controller_->NotifyParentWindowPositionChanged();
                break;
            case WM_DPICHANGED:
                if (!self->fullscreen_) {
                    const auto* bounds = reinterpret_cast<const RECT*>(lparam);
                    SetWindowPos(window, nullptr, bounds->left, bounds->top,
                        bounds->right - bounds->left, bounds->bottom - bounds->top, SWP_NOZORDER | SWP_NOACTIVATE);
                }
                self->resize();
                return 0;
            case WM_GETMINMAXINFO: {
                auto* limits = reinterpret_cast<MINMAXINFO*>(lparam);
                const auto dpi = static_cast<int>(GetDpiForWindow(window));
                RECT bounds{0, 0, MulDiv(self->manifest_.window.min_width, dpi, 96), MulDiv(self->manifest_.window.min_height, dpi, 96)};
                AdjustWindowRectExForDpi(&bounds, WS_OVERLAPPEDWINDOW, FALSE, 0, static_cast<UINT>(dpi));
                limits->ptMinTrackSize = {bounds.right - bounds.left, bounds.bottom - bounds.top};
                return 0;
            }
            case WM_SETFOCUS:
                if (self->controller_) self->controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                return 0;
            case WM_ACTIVATEAPP:
                self->log_.event("window.focus", {{"active", wparam != 0}});
                break;
            case WM_QUERYENDSESSION:
                self->closing_ = true;
                self->close_browser();
                return TRUE;
            case WM_DESTROY:
                self->window_ = nullptr;
                PostQuitMessage(self->exit_code_);
                return 0;
            default:
                break;
            }
        } catch (const std::exception& error) {
            self->fail("window.operation-failed", error.what());
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    LaunchOptions options_;
    Manifest manifest_;
    std::filesystem::path app_directory_;
    std::filesystem::path data_directory_;
    std::filesystem::path browser_profile_;
    std::string trusted_origin_;
    std::string browser_version_;
    Log& log_;
    HWND window_ = nullptr;
    bool fullscreen_ = false;
    LONG_PTR saved_style_ = 0;
    WINDOWPLACEMENT placement_{};
    bool initializing_ = false;
    bool environment_created_ = false;
    bool empty_process_inventory_ = false;
    bool controller_requested_ = false;
    bool trusted_document_loaded_ = false;
    bool closing_ = false;
    bool browser_closed_ = false;
    bool browser_exited_ = false;
    bool events_registered_ = false;
    bool exited_registered_ = false;
    int exit_code_ = 0;
    Clock::time_point close_requested_{};
    LifecycleDeadlines deadlines_;
    std::optional<Clock::time_point> shutdown_acknowledged_;
    std::set<std::uint64_t> denied_navigations_;
    Handle browser_process_;
    std::shared_ptr<ResourceService> service_;
    std::shared_ptr<CompletionQueue> completions_;
    std::unique_ptr<WorkQueue> workers_;
    std::map<std::uint64_t, PendingRequest> pending_;
    CancellationRegistry cancellations_;
    std::uint64_t next_request_ = 1;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Environment5> environment5_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> webview_;
    ComPtr<ICoreWebView2_22> webview22_;
    EventRegistrationToken exited_token_{};
    EventRegistrationToken resource_token_{};
    EventRegistrationToken navigation_token_{};
    EventRegistrationToken frame_navigation_token_{};
    EventRegistrationToken new_window_token_{};
    EventRegistrationToken permission_token_{};
    EventRegistrationToken navigation_completed_token_{};
    EventRegistrationToken process_failed_token_{};
    EventRegistrationToken fullscreen_token_{};
    EventRegistrationToken download_token_{};
    EventRegistrationToken accelerator_token_{};
};

int run(HINSTANCE instance, int show, Clock::time_point started) {
    const auto options = parse_options();
    if (options.version) {
        std::cout << R"({"host":"exo-webview2","version":"0.1.0","protocolVersion":1})" << '\n';
        return 0;
    }
    auto manifest = load_manifest(options.manifest);
    validate_launch(manifest, options);
    const auto app = std::filesystem::absolute(options.manifest).parent_path();
    const auto data = local_data_directory(manifest.id);
    const auto session = session_name();
    const auto browser_profile = data / L"browser" / L"profile";
    // A stable profile preserves browser IndexedDB and caches. Different app
    // identities remain independent; a second instance of this app is explicit
    // failure instead of sharing ownership of Chromium subprocesses.
    Handle instance_mutex(CreateMutexW(nullptr, FALSE, (L"Local\\ExoJS.NativeRuntime." + wide(manifest.id)).c_str()));
    if (!instance_mutex) throw std::runtime_error("Cannot create application instance lock");
    const auto instance_lock = WaitForSingleObject(instance_mutex.get(), 0);
    if (instance_lock != WAIT_OBJECT_0 && instance_lock != WAIT_ABANDONED) {
        throw std::runtime_error("An instance of this application identity is already running");
    }
    struct ReleaseInstance { HANDLE handle; ~ReleaseInstance() { ReleaseMutex(handle); } } release_instance{instance_mutex.get()};
    const auto log_path = options.log_file.empty() ? data / L"logs" / (session + L".jsonl") : std::filesystem::absolute(options.log_file);
    Log log(log_path, started);
    log.event("host.start", {{"sourceCommit", EXO_RUNTIME_SOURCE_REVISION}, {"profile", manifest.profile},
        {"hostVersion", "0.1.0"}, {"appId", manifest.id}, {"browserStorage", "persistent"},
        {"debugPort", options.debug_port}, {"gpuDiagnostics", options.gpu_diagnostics},
        {"minimumBrowserVersion", utf8(CORE_WEBVIEW_TARGET_PRODUCT_VERSION)}});
    clear_browser_environment_overrides();
    const auto runtime = manifest.distribution == "fixed"
        ? app / wide(validate_relative_path(manifest.runtime_path)) : std::filesystem::path();
    CoString version;
    const auto detected = GetAvailableCoreWebView2BrowserVersionString(runtime.empty() ? nullptr : runtime.c_str(), version.address());
    if (FAILED(detected)) {
        log.event("runtime.missing", {{"hresult", static_cast<unsigned long>(detected)}, {"runtimeKind", manifest.distribution}});
        return 78;
    }
    int comparison = 0;
    require_hr(CompareBrowserVersions(version.get(), CORE_WEBVIEW_TARGET_PRODUCT_VERSION, &comparison), "Compare runtime versions");
    if (comparison < 0) throw std::runtime_error("Installed browser runtime is below the host's supported minimum");
    if (options.doctor) {
        const nlohmann::json result{{"host", "exo-webview2"}, {"hostVersion", "0.1.0"}, {"browserVersion", version.string()},
            {"runtimeKind", manifest.distribution}, {"platform", "windows"}, {"architecture", "x64"},
            {"gpuQualified", false}, {"browserStorage", "persistent"}};
        std::cout << result.dump() << '\n';
        log.event("runtime.doctor", result);
        return 0;
    }
    std::filesystem::create_directories(browser_profile);
    auto host = std::make_shared<RuntimeHost>(options, manifest, app, data, browser_profile, log);
    host->create_window(instance, show);
    try {
        host->start();
    } catch (const std::exception& error) {
        host->start_failed(error.what());
    }
    MSG message{};
    int received = 0;
    while ((received = GetMessageW(&message, nullptr, 0, 0)) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    if (received == -1) throw std::runtime_error("Native window message loop failed");
    host->final_report();
    return host->exit_code();
}

} // namespace exo::runtime::windows

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
    const auto started = std::chrono::steady_clock::now();
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    const auto com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(com)) return 70;
    int result = 70;
    try {
        result = exo::runtime::windows::run(instance, show, started);
    } catch (const std::exception& error) {
        const auto text = nlohmann::json{{"event", "host.fatal"}, {"error", error.what()}, {"pid", GetCurrentProcessId()}}.dump();
        std::cerr << text << '\n';
        OutputDebugStringW(exo::runtime::windows::wide(text).c_str());
    }
    CoUninitialize();
    return result;
}
