#pragma once

#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

#include <nlohmann/json.hpp>

#include "exo/runtime/runtime.hpp"

namespace exo::runtime::windows {

inline std::wstring wide(std::string_view value) {
    if (value.empty()) return {};
    if (value.size() > static_cast<std::size_t>(INT_MAX)) throw std::invalid_argument("UTF-8 string too long");
    const auto length = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0);
    if (!length) throw std::invalid_argument("Invalid UTF-8 string");
    std::wstring result(static_cast<std::size_t>(length), L'\0');
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), length)) {
        throw std::invalid_argument("Cannot decode UTF-8 string");
    }
    return result;
}

inline std::string utf8(std::wstring_view value) {
    if (value.empty()) return {};
    if (value.size() > static_cast<std::size_t>(INT_MAX)) throw std::invalid_argument("UTF-16 string too long");
    const auto length = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr);
    if (!length) throw std::invalid_argument("Invalid UTF-16 string");
    std::string result(static_cast<std::size_t>(length), '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), length, nullptr, nullptr)) {
        throw std::invalid_argument("Cannot encode UTF-16 string");
    }
    return result;
}

inline void require_hr(HRESULT result, std::string_view operation) {
    if (FAILED(result)) {
        throw std::runtime_error(std::string(operation) + " failed (HRESULT " + std::to_string(static_cast<unsigned long>(result)) + ")");
    }
}

class CoString {
public:
    ~CoString() { CoTaskMemFree(value_); }
    LPWSTR* address() { return &value_; }
    const wchar_t* get() const { return value_ ? value_ : L""; }
    std::string string() const { return utf8(get()); }
private:
    LPWSTR value_ = nullptr;
};

class Handle {
public:
    Handle() = default;
    explicit Handle(HANDLE value) : value_(value) {}
    ~Handle() { reset(); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    void reset(HANDLE value = nullptr) {
        if (value_ && value_ != INVALID_HANDLE_VALUE) CloseHandle(value_);
        value_ = value;
    }
    HANDLE get() const { return value_; }
    explicit operator bool() const { return value_ && value_ != INVALID_HANDLE_VALUE; }
private:
    HANDLE value_ = nullptr;
};

inline std::filesystem::path executable_directory() {
    std::wstring path(32768, L'\0');
    const auto length = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    if (!length || length >= path.size()) throw std::runtime_error("Cannot determine executable directory");
    path.resize(length);
    return std::filesystem::path(path).parent_path();
}

inline std::filesystem::path local_data_directory(std::string_view id) {
    CoString path;
    require_hr(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, path.address()), "LocalAppData");
    return std::filesystem::path(path.get()) / L"ExoJS" / wide(id);
}

inline std::wstring session_name() {
    GUID id{};
    require_hr(CoCreateGuid(&id), "Create browser session identity");
    wchar_t text[40]{};
    if (!StringFromGUID2(id, text, 40)) throw std::runtime_error("Cannot format browser session identity");
    return L"session-" + std::wstring(text + 1, 36);
}

class Log {
public:
    Log(const std::filesystem::path& path, std::chrono::steady_clock::time_point started) : started_(started) {
        std::filesystem::create_directories(path.parent_path());
        file_.open(path, std::ios::out | std::ios::app);
        if (!file_) throw std::runtime_error("Cannot create native diagnostic log");
    }

    void event(std::string_view name, nlohmann::json fields = nlohmann::json::object()) {
        fields["event"] = name;
        fields["elapsedMs"] = elapsed_ms();
        fields["pid"] = GetCurrentProcessId();
        const auto text = fields.dump() + "\n";
        file_ << text;
        file_.flush();
        std::cerr << text;
        OutputDebugStringW(wide(text).c_str());
    }

    double elapsed_ms() const {
        return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started_).count();
    }

private:
    std::ofstream file_;
    std::chrono::steady_clock::time_point started_;
};


class InstanceLock {
public:
    explicit InstanceLock(const std::string& id)
        : mutex_(CreateMutexW(nullptr, FALSE, (L"Local\\ExoJS.NativeRuntime." + wide(id)).c_str())) {
        if (!mutex_) throw std::runtime_error("Cannot create application instance lock");
        const auto status = WaitForSingleObject(mutex_.get(), 0);
        if (status != WAIT_OBJECT_0 && status != WAIT_ABANDONED) {
            throw std::runtime_error("An instance of this application identity is already running");
        }
    }

    ~InstanceLock() { ReleaseMutex(mutex_.get()); }

private:
    Handle mutex_;
};

inline void apply_min_window_size(HWND window, const WindowOptions& options, MINMAXINFO& info) {
    const auto dpi = GetDpiForWindow(window);
    RECT bounds{0, 0, MulDiv(options.min_width, static_cast<int>(dpi), 96),
        MulDiv(options.min_height, static_cast<int>(dpi), 96)};
    AdjustWindowRectExForDpi(&bounds, static_cast<DWORD>(GetWindowLongPtrW(window, GWL_STYLE)),
        FALSE, static_cast<DWORD>(GetWindowLongPtrW(window, GWL_EXSTYLE)), dpi);
    info.ptMinTrackSize = {bounds.right - bounds.left, bounds.bottom - bounds.top};
}

class BorderlessWindow {
public:
    bool enabled() const { return enabled_; }

    bool set(HWND window, bool value) {
        if (!window || enabled_ == value) return false;
        if (value) {
            placement_.length = sizeof(placement_);
            if (!GetWindowPlacement(window, &placement_)) throw std::runtime_error("Cannot preserve window placement");
            saved_style_ = GetWindowLongPtrW(window, GWL_STYLE);
            MONITORINFO monitor{sizeof(MONITORINFO)};
            if (!GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor)) {
                throw std::runtime_error("Cannot determine fullscreen monitor");
            }
            SetWindowLongPtrW(window, GWL_STYLE, saved_style_ & ~static_cast<LONG_PTR>(WS_OVERLAPPEDWINDOW));
            SetWindowPos(window, HWND_TOP, monitor.rcMonitor.left, monitor.rcMonitor.top,
                monitor.rcMonitor.right - monitor.rcMonitor.left, monitor.rcMonitor.bottom - monitor.rcMonitor.top,
                SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        } else {
            SetWindowLongPtrW(window, GWL_STYLE, saved_style_);
            SetWindowPlacement(window, &placement_);
            SetWindowPos(window, nullptr, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        }
        enabled_ = value;
        return true;
    }

private:
    WINDOWPLACEMENT placement_{};
    LONG_PTR saved_style_ = 0;
    bool enabled_ = false;
};

struct LaunchOptions {
    std::filesystem::path manifest = executable_directory() / L"application.json";
    std::filesystem::path log_file;
    std::filesystem::path user_data;
    std::string url;
    std::string profile;
    bool comparison = false;
    bool explicit_manifest = false;
    bool devtools = false;
    bool doctor = false;
    bool version = false;
    bool gpu_diagnostics = false;
    unsigned debug_port = 0;
    unsigned exit_after_ms = 0;
};

inline unsigned unsigned_option(std::wstring_view value, unsigned minimum, unsigned maximum) {
    if (value.empty()) throw std::invalid_argument("Missing numeric option value");
    std::uint64_t number = 0;
    for (const auto digit : value) {
        if (digit < L'0' || digit > L'9') throw std::invalid_argument("Expected unsigned decimal option");
        number = number * 10 + static_cast<unsigned>(digit - L'0');
        if (number > maximum) throw std::invalid_argument("Option is above its maximum");
    }
    if (number < minimum) throw std::invalid_argument("Option is below its minimum");
    return static_cast<unsigned>(number);
}

inline LaunchOptions parse_options() {
    int count = 0;
    auto arguments = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!arguments) throw std::runtime_error("Cannot read process arguments");
    LaunchOptions options;
    try {
        for (int index = 1; index < count; ++index) {
            const std::wstring_view argument(arguments[index]);
            auto next = [&]() -> std::wstring_view {
                if (++index >= count) throw std::invalid_argument("Missing option value");
                return arguments[index];
            };
            if (argument == L"--app" || argument == L"--manifest") {
                options.manifest = next();
                options.explicit_manifest = true;
            }
            else if (argument == L"--url") options.url = utf8(next());
            else if (argument == L"--profile") options.profile = utf8(next());
            else if (argument == L"--log-file") options.log_file = next();
            else if (argument == L"--user-data") options.user_data = next();
            else if (argument == L"--comparison") options.comparison = true;
            else if (argument == L"--devtools") options.devtools = true;
            else if (argument == L"--doctor") options.doctor = true;
            else if (argument == L"--version") options.version = true;
            else if (argument == L"--gpu-diagnostics") options.gpu_diagnostics = true;
            else if (argument == L"--debug-port") options.debug_port = unsigned_option(next(), 1024, 65535);
            else if (argument == L"--exit-after-ms") options.exit_after_ms = unsigned_option(next(), 1, 600000);
            else throw std::invalid_argument("Unknown native host option: " + utf8(argument));
        }
        LocalFree(arguments);
    } catch (...) {
        LocalFree(arguments);
        throw;
    }
    return options;
}

inline void validate_launch(Manifest& manifest, const LaunchOptions& options) {
    if (options.comparison) throw std::invalid_argument("Comparison mode does not load an application manifest");
    if (!options.user_data.empty()) throw std::invalid_argument("User-data overrides are restricted to comparison hosts");
    if (!options.profile.empty()) {
        if (manifest.profile == "release" || options.profile == "release") {
            throw std::invalid_argument("The release profile cannot be changed through launch options");
        }
        if (options.profile != "development" && options.profile != "debug" && options.profile != "profiling") {
            throw std::invalid_argument("Unknown native launch profile");
        }
        manifest.profile = options.profile;
    }
    if (manifest.profile == "release") {
        if (!options.url.empty() || options.devtools || options.debug_port || options.exit_after_ms || options.gpu_diagnostics) {
            throw std::invalid_argument("Development launch options are disabled in release applications");
        }
        if (manifest.distribution == "evergreen") throw std::invalid_argument("Release applications require a bundled browser runtime");
    }
    if (!options.url.empty() && (manifest.profile != "development" || !is_loopback_development_url(options.url))) {
        throw std::invalid_argument("A development URL must be an explicit loopback URL in the development profile");
    }
}

} // namespace exo::runtime::windows
