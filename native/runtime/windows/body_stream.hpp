#pragma once

#include <windows.h>
#include <objidl.h>
#include <wrl.h>

#include <algorithm>
#include <array>
#include <cstring>
#include <limits>
#include <mutex>
#include <stop_token>

#include "exo/runtime/runtime.hpp"

namespace exo::runtime::windows {

// WebView2 reads an agile IStream on its background thread. Each stream has its
// own cursor; the validated native file is shared and uses positional reads.
class BodyStream final : public Microsoft::WRL::RuntimeClass<
                             Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
                             IStream, Microsoft::WRL::FtmBase> {
public:
    BodyStream(Response response, std::stop_token stop, std::shared_ptr<void> cancellation_owner = {})
        : response_(std::move(response)), stop_(stop), cancellation_owner_(std::move(cancellation_owner)) {}

    HRESULT STDMETHODCALLTYPE Read(void* destination, ULONG count, ULONG* read) override {
        if (read) *read = 0;
        if (!destination && count) return STG_E_INVALIDPOINTER;
        std::lock_guard lock(mutex_);
        if (stop_.stop_requested()) return E_ABORT;
        const auto available = position_ < response_.length ? response_.length - position_ : 0;
        const auto wanted = static_cast<std::size_t>(std::min<std::uint64_t>(count, available));
        if (!wanted) return count ? S_FALSE : S_OK;
        try {
            std::size_t obtained = 0;
            if (response_.file) {
                obtained = response_.file->read_at(response_.offset + position_,
                    {static_cast<std::byte*>(destination), wanted}, stop_);
            } else if (response_.memory) {
                if (position_ > response_.memory->size() || wanted > response_.memory->size() - position_) {
                    return STG_E_READFAULT;
                }
                std::memcpy(destination, response_.memory->data() + position_, wanted);
                obtained = wanted;
            } else {
                return STG_E_READFAULT;
            }
            if (obtained > wanted) return STG_E_READFAULT;
            position_ += obtained;
            if (read) *read = static_cast<ULONG>(obtained);
            return obtained == count ? S_OK : S_FALSE;
        } catch (const Error& error) {
            return error.status == 499 ? E_ABORT : STG_E_READFAULT;
        } catch (...) {
            return STG_E_READFAULT;
        }
    }

    HRESULT STDMETHODCALLTYPE Seek(LARGE_INTEGER displacement, DWORD origin, ULARGE_INTEGER* result) override {
        std::lock_guard lock(mutex_);
        std::uint64_t base = 0;
        if (origin == STREAM_SEEK_CUR) base = position_;
        else if (origin == STREAM_SEEK_END) base = response_.length;
        else if (origin != STREAM_SEEK_SET) return STG_E_INVALIDFUNCTION;
        std::uint64_t next = 0;
        if (displacement.QuadPart < 0) {
            const auto distance = static_cast<std::uint64_t>(-(displacement.QuadPart + 1)) + 1;
            if (distance > base) return STG_E_INVALIDFUNCTION;
            next = base - distance;
        } else {
            const auto distance = static_cast<std::uint64_t>(displacement.QuadPart);
            if (distance > std::numeric_limits<std::uint64_t>::max() - base) return STG_E_INVALIDFUNCTION;
            next = base + distance;
        }
        position_ = next;
        if (result) result->QuadPart = next;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE Stat(STATSTG* stat, DWORD) override {
        if (!stat) return STG_E_INVALIDPOINTER;
        *stat = {};
        stat->type = STGTY_STREAM;
        stat->cbSize.QuadPart = response_.length;
        stat->grfMode = STGM_READ;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE Clone(IStream** stream) override {
        if (!stream) return E_POINTER;
        *stream = nullptr;
        std::lock_guard lock(mutex_);
        auto clone = Microsoft::WRL::Make<BodyStream>(response_, stop_, cancellation_owner_);
        if (!clone) return E_OUTOFMEMORY;
        clone->position_ = position_;
        return clone.CopyTo(stream);
    }

    HRESULT STDMETHODCALLTYPE CopyTo(IStream* output, ULARGE_INTEGER count,
                                     ULARGE_INTEGER* read, ULARGE_INTEGER* written) override {
        if (read) read->QuadPart = 0;
        if (written) written->QuadPart = 0;
        if (!output) return STG_E_INVALIDPOINTER;
        std::array<std::byte, 65536> buffer{};
        std::uint64_t total = 0;
        while (total < count.QuadPart) {
            const auto wanted = static_cast<ULONG>(std::min<std::uint64_t>(buffer.size(), count.QuadPart - total));
            ULONG obtained = 0;
            const auto hr = Read(buffer.data(), wanted, &obtained);
            if (FAILED(hr)) return hr;
            if (read) read->QuadPart += obtained;
            ULONG copied = 0;
            const auto out_hr = output->Write(buffer.data(), obtained, &copied);
            if (written) written->QuadPart += copied;
            if (FAILED(out_hr)) return out_hr;
            if (copied != obtained) return STG_E_WRITEFAULT;
            total += obtained;
            if (obtained < wanted) return S_FALSE;
        }
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE Write(const void*, ULONG, ULONG* written) override {
        if (written) *written = 0;
        return STG_E_ACCESSDENIED;
    }
    HRESULT STDMETHODCALLTYPE SetSize(ULARGE_INTEGER) override { return STG_E_ACCESSDENIED; }
    HRESULT STDMETHODCALLTYPE Commit(DWORD) override { return S_OK; }
    HRESULT STDMETHODCALLTYPE Revert() override { return STG_E_INVALIDFUNCTION; }
    HRESULT STDMETHODCALLTYPE LockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return STG_E_INVALIDFUNCTION; }
    HRESULT STDMETHODCALLTYPE UnlockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return STG_E_INVALIDFUNCTION; }

private:
    Response response_;
    std::stop_token stop_;
    std::shared_ptr<void> cancellation_owner_;
    std::mutex mutex_;
    std::uint64_t position_ = 0;
};

} // namespace exo::runtime::windows
