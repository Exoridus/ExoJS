#include "exo/runtime/runtime.hpp"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <limits>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace exo::runtime {
namespace {

void cancelled(std::stop_token stop) {
    if (stop.stop_requested()) throw Error(499, "cancelled", "Native I/O cancelled");
}

std::vector<std::string> components(std::string_view input) {
    const auto path = validate_relative_path(input);
    std::vector<std::string> result;
    std::size_t start = 0;
    for (;;) {
        const auto end = path.find('/', start);
        result.push_back(path.substr(start, end == std::string::npos ? path.size() - start : end - start));
        if (end == std::string::npos) break;
        start = end + 1;
    }
    return result;
}

std::string temporary_name() {
    static std::atomic<std::uint64_t> counter{0};
    return ".exo-write-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + "-" + std::to_string(counter.fetch_add(1)) + ".tmp";
}

std::string hex64(std::uint64_t value) {
    char buffer[17];
    std::snprintf(buffer, sizeof(buffer), "%016llx", static_cast<unsigned long long>(value));
    return buffer;
}

std::string make_etag(std::uint64_t identity_a, std::uint64_t identity_b, std::uint64_t size, std::uint64_t stamp) {
    return "\"exo-" + hex64(identity_a) + "-" + hex64(identity_b) + "-" + hex64(size) + "-" + hex64(stamp) + "\"";
}

#ifdef _WIN32
class Handle {
public:
    explicit Handle(HANDLE value = INVALID_HANDLE_VALUE) : value_(value) {}
    ~Handle() { if (value_ != INVALID_HANDLE_VALUE && value_ != nullptr) CloseHandle(value_); }
    Handle(Handle&& other) noexcept : value_(std::exchange(other.value_, INVALID_HANDLE_VALUE)) {}
    Handle& operator=(Handle&& other) noexcept { std::swap(value_, other.value_); return *this; }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    HANDLE get() const noexcept { return value_; }
private:
    HANDLE value_;
};

[[noreturn]] void io_error(std::string_view operation = "file operation") {
    const auto code = GetLastError();
    const auto detail = " (" + std::string(operation) + ", Win32 " + std::to_string(code) + ")";
    if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND) throw Error(404, "not_found", "File does not exist" + detail);
    if (code == ERROR_ACCESS_DENIED || code == ERROR_SHARING_VIOLATION) throw Error(403, "access_denied", "File access is denied" + detail);
    throw Error(500, "io_error", "Native file operation failed" + detail);
}

std::filesystem::path handle_path(HANDLE file) {
    const auto size = GetFinalPathNameByHandleW(file, nullptr, 0, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (size == 0) io_error();
    std::wstring name(size, L'\0');
    const auto written = GetFinalPathNameByHandleW(file, name.data(), size, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (written == 0 || written >= size) io_error();
    name.resize(written);
    return std::filesystem::path(name);
}

void verify_handle(HANDLE file, bool directory) {
    FILE_ATTRIBUTE_TAG_INFO info{};
    if (!GetFileInformationByHandleEx(file, FileAttributeTagInfo, &info, sizeof(info))) io_error();
    if ((info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
        ((info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) != directory)
        throw Error(403, "unsafe_path", "Links and non-regular paths are forbidden");
    if (!directory && GetFileType(file) != FILE_TYPE_DISK) throw Error(403, "unsafe_path", "Only regular files are supported");
}

Handle open_directory(const std::filesystem::path& path) {
    Handle directory(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES | FILE_TRAVERSE,
        FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (directory.get() == INVALID_HANDLE_VALUE) io_error("open directory");
    verify_handle(directory.get(), true);
    return directory;
}

class NativeReadFile final : public ReadFile {
public:
    explicit NativeReadFile(Handle file) : file_(std::move(file)) {
        LARGE_INTEGER size{};
        if (!GetFileSizeEx(file_.get(), &size) || size.QuadPart < 0) io_error();
        size_ = static_cast<std::uint64_t>(size.QuadPart);
        BY_HANDLE_FILE_INFORMATION details{};
        if (!GetFileInformationByHandle(file_.get(), &details)) io_error();
        const auto index = (static_cast<std::uint64_t>(details.nFileIndexHigh) << 32) | details.nFileIndexLow;
        const auto stamp = (static_cast<std::uint64_t>(details.ftLastWriteTime.dwHighDateTime) << 32) | details.ftLastWriteTime.dwLowDateTime;
        etag_ = make_etag(details.dwVolumeSerialNumber, index, size_, stamp);
    }
    std::uint64_t size() const noexcept override { return size_; }
    std::string etag() const override { return etag_; }
    std::size_t read_at(std::uint64_t offset, std::span<std::byte> bytes, std::stop_token stop) const override {
        cancelled(stop);
        if (offset > size_) throw Error(416, "invalid_range", "Read offset exceeds file size");
        const auto total = static_cast<std::size_t>(std::min<std::uint64_t>(bytes.size(), size_ - offset));
        std::size_t done = 0;
        while (done < total) {
            cancelled(stop);
            const auto position = offset + done;
            Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
            if (!event.get()) io_error();
            OVERLAPPED operation{};
            operation.Offset = static_cast<DWORD>(position & 0xffffffffu);
            operation.OffsetHigh = static_cast<DWORD>(position >> 32);
            operation.hEvent = event.get();
            DWORD count = 0;
            const auto chunk = static_cast<DWORD>(std::min<std::size_t>(64 * 1024, total - done));
            const BOOL immediate = ::ReadFile(file_.get(), bytes.data() + done, chunk, &count, &operation);
            if (!immediate && GetLastError() != ERROR_IO_PENDING) io_error();
            if (!immediate) {
                std::stop_callback on_stop(stop, [&] { CancelIoEx(file_.get(), &operation); });
                if (!GetOverlappedResult(file_.get(), &operation, &count, TRUE)) {
                    cancelled(stop);
                    io_error();
                }
            }
            cancelled(stop);
            if (count == 0) break;
            done += count;
        }
        return done;
    }
private:
    Handle file_;
    std::uint64_t size_ = 0;
    std::string etag_;
};
#else
class Handle {
public:
    explicit Handle(int value = -1) : value_(value) {}
    ~Handle() { if (value_ >= 0) close(value_); }
    Handle(Handle&& other) noexcept : value_(std::exchange(other.value_, -1)) {}
    Handle& operator=(Handle&& other) noexcept { std::swap(value_, other.value_); return *this; }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    int get() const noexcept { return value_; }
private:
    int value_;
};

[[noreturn]] void io_error() {
    if (errno == ENOENT) throw Error(404, "not_found", "File does not exist");
    if (errno == EACCES || errno == EPERM || errno == ELOOP || errno == ENOTDIR)
        throw Error(403, "access_denied", "File access is denied");
    throw Error(500, "io_error", "Native file operation failed");
}

class NativeReadFile final : public ReadFile {
public:
    explicit NativeReadFile(Handle file) : file_(std::move(file)) {
        struct stat info{};
        if (fstat(file_.get(), &info) != 0) io_error();
        if (!S_ISREG(info.st_mode) || info.st_size < 0) throw Error(403, "unsafe_path", "Only regular files are supported");
        size_ = static_cast<std::uint64_t>(info.st_size);
        etag_ = make_etag(static_cast<std::uint64_t>(info.st_dev), static_cast<std::uint64_t>(info.st_ino), size_,
                          static_cast<std::uint64_t>(info.st_mtime));
    }
    std::uint64_t size() const noexcept override { return size_; }
    std::string etag() const override { return etag_; }
    std::size_t read_at(std::uint64_t offset, std::span<std::byte> bytes, std::stop_token stop) const override {
        cancelled(stop);
        if (offset > size_) throw Error(416, "invalid_range", "Read offset exceeds file size");
        const auto total = static_cast<std::size_t>(std::min<std::uint64_t>(bytes.size(), size_ - offset));
        std::size_t done = 0;
        while (done < total) {
            cancelled(stop);
            const auto count = pread(file_.get(), bytes.data() + done, std::min<std::size_t>(64 * 1024, total - done), static_cast<off_t>(offset + done));
            if (count < 0) { if (errno == EINTR) continue; io_error(); }
            if (count == 0) break;
            done += static_cast<std::size_t>(count);
        }
        return done;
    }
private:
    Handle file_;
    std::uint64_t size_ = 0;
    std::string etag_;
};
#endif
} // namespace

struct FileRoot::Impl {
    bool writable;
    Handle root;
#ifdef _WIN32
    std::filesystem::path root_path;
#endif
    Impl(const std::filesystem::path& path, bool write) : writable(write) {
        if (write) {
            std::error_code ec;
            std::filesystem::create_directories(path, ec);
            if (ec) throw Error(403, "access_denied", "Cannot create storage root");
        }
#ifdef _WIN32
        root = open_directory(path);
        root_path = handle_path(root.get());
#else
        root = Handle(::open(path.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW));
        if (root.get() < 0) io_error();
#endif
    }

#ifdef _WIN32
    struct Parent {
        std::filesystem::path path;
        std::vector<Handle> locks;
    };
    Parent parent(const std::vector<std::string>& parts, bool create) const {
        Parent result{root_path, {}};
        for (std::size_t i = 0; i + 1 < parts.size(); ++i) {
            result.path /= std::filesystem::path(std::u8string(parts[i].begin(), parts[i].end()));
            if (create && !CreateDirectoryW(result.path.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) io_error();
            result.locks.push_back(open_directory(result.path));
            // Directory handles deny FILE_SHARE_DELETE for the operation's
            // entire lifetime. Junction replacement cannot race a later open.
            result.path = handle_path(result.locks.back().get());
        }
        return result;
    }
#else
    Handle parent(const std::vector<std::string>& parts, bool create) const {
        Handle directory(fcntl(root.get(), F_DUPFD_CLOEXEC, 0));
        if (directory.get() < 0) io_error();
        for (std::size_t i = 0; i + 1 < parts.size(); ++i) {
            if (create && mkdirat(directory.get(), parts[i].c_str(), 0700) != 0 && errno != EEXIST) io_error();
            Handle next(openat(directory.get(), parts[i].c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW));
            if (next.get() < 0) io_error();
            directory = std::move(next);
        }
        return directory;
    }
#endif
};

FileRoot::FileRoot(const std::filesystem::path& path, bool writable) : impl_(std::make_unique<Impl>(path, writable)) {}
FileRoot::~FileRoot() = default;

std::shared_ptr<ReadFile> FileRoot::open(std::string_view relative) const {
    const auto parts = components(relative);
    auto parent = impl_->parent(parts, false);
#ifdef _WIN32
    const auto target = parent.path / std::filesystem::path(std::u8string(parts.back().begin(), parts.back().end()));
    Handle file(CreateFileW(target.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OVERLAPPED, nullptr));
    if (file.get() == INVALID_HANDLE_VALUE) io_error();
    verify_handle(file.get(), false);
    return std::make_shared<NativeReadFile>(std::move(file));
#else
    Handle file(openat(parent.get(), parts.back().c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK));
    if (file.get() < 0) io_error();
    return std::make_shared<NativeReadFile>(std::move(file));
#endif
}

void FileRoot::write_atomic(std::string_view relative, std::span<const std::byte> bytes, std::stop_token stop) const {
    if (!impl_->writable) throw Error(403, "read_only", "This content root is read-only");
    if (bytes.size() > max_write_bytes) throw Error(413, "body_too_large", "Write exceeds the native limit");
    cancelled(stop);
    const auto parts = components(relative);
    auto parent = impl_->parent(parts, true);
    const auto temporary = temporary_name();
#ifdef _WIN32
    const auto target = parent.path / std::filesystem::path(std::u8string(parts.back().begin(), parts.back().end()));
    const auto temp = parent.path / std::filesystem::path(std::u8string(temporary.begin(), temporary.end()));
    const auto attributes = GetFileAttributesW(target.c_str());
    if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0)
        throw Error(403, "unsafe_path", "Cannot replace a link or directory");
    bool committed = false;
    try {
        Handle rename_handle;
        {
            Handle file(CreateFileW(temp.c_str(), GENERIC_WRITE, FILE_SHARE_DELETE, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
            if (file.get() == INVALID_HANDLE_VALUE) io_error("create replacement file");
            std::size_t written = 0;
            while (written < bytes.size()) {
                cancelled(stop);
                DWORD count = 0;
                if (!WriteFile(file.get(), bytes.data() + written, static_cast<DWORD>(std::min<std::size_t>(64 * 1024, bytes.size() - written)), &count, nullptr) || count == 0) io_error();
                written += count;
            }
            if (!FlushFileBuffers(file.get())) io_error("flush replacement file");
            // Reopen the same kernel file object, not its temporary pathname.
            // Close WRITE access before publication so new readers need not
            // admit in-place writes or encounter a transient sharing failure.
            rename_handle = Handle(ReOpenFile(file.get(), DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, 0));
            if (rename_handle.get() == INVALID_HANDLE_VALUE) io_error("prepare atomic replacement");
        }
        cancelled(stop);
        // Legacy MoveFileEx replacement rejects an open destination even
        // when its readers share DELETE. POSIX rename semantics preserve
        // their old file objects while subsequent opens see the new one.
        // Ancestor handles still deny DELETE and pin the validated path.
        const auto& filename = target.native();
        const auto name_bytes = filename.size() * sizeof(wchar_t);
        std::vector<std::byte> storage(sizeof(FILE_RENAME_INFO) + name_bytes);
        auto* rename = reinterpret_cast<FILE_RENAME_INFO*>(storage.data());
        rename->Flags = FILE_RENAME_FLAG_REPLACE_IF_EXISTS | FILE_RENAME_FLAG_POSIX_SEMANTICS;
        rename->RootDirectory = nullptr;
        rename->FileNameLength = static_cast<DWORD>(name_bytes);
        std::memcpy(rename->FileName, filename.data(), name_bytes);
        if (!SetFileInformationByHandle(rename_handle.get(), FileRenameInfoEx, rename, static_cast<DWORD>(storage.size()))) io_error("atomic replacement");
        committed = true;
    } catch (...) {
        if (!committed) DeleteFileW(temp.c_str());
        throw;
    }
#else
    struct stat target{};
    if (fstatat(parent.get(), parts.back().c_str(), &target, AT_SYMLINK_NOFOLLOW) == 0 && !S_ISREG(target.st_mode))
        throw Error(403, "unsafe_path", "Cannot replace a link or non-regular file");
    bool created = false;
    try {
        Handle file(openat(parent.get(), temporary.c_str(), O_WRONLY | O_CLOEXEC | O_CREAT | O_EXCL | O_NOFOLLOW, 0600));
        if (file.get() < 0) io_error();
        created = true;
        std::size_t written = 0;
        while (written < bytes.size()) {
            cancelled(stop);
            const auto count = ::write(file.get(), bytes.data() + written, std::min<std::size_t>(64 * 1024, bytes.size() - written));
            if (count < 0) { if (errno == EINTR) continue; io_error(); }
            if (count == 0) throw Error(500, "io_error", "Native write made no progress");
            written += static_cast<std::size_t>(count);
        }
        if (fsync(file.get()) != 0) io_error();
        cancelled(stop);
        if (renameat(parent.get(), temporary.c_str(), parent.get(), parts.back().c_str()) != 0) io_error();
        created = false;
        if (fsync(parent.get()) != 0) io_error();
    } catch (...) {
        if (created) unlinkat(parent.get(), temporary.c_str(), 0);
        throw;
    }
#endif
}
} // namespace exo::runtime
