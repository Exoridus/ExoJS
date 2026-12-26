#pragma once

#include <windows.h>
#include <objbase.h>

#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <stop_token>
#include <thread>
#include <vector>

namespace exo::runtime::windows {

// Jobs carry no WebView2 objects. A marshaled request IStream, if present, is
// unmarshaled in the worker's MTA. Completions return to the window message pump.
class WorkQueue {
public:
    explicit WorkQueue(std::size_t threads = 4) {
        try {
            for (std::size_t index = 0; index < threads; ++index) {
                threads_.emplace_back([this] {
                    const auto com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
                    for (;;) {
                        std::function<void(std::stop_token)> job;
                        {
                            std::unique_lock lock(mutex_);
                            ready_.wait(lock, [this] { return closed_ || !jobs_.empty(); });
                            if (jobs_.empty()) break;
                            job = std::move(jobs_.front());
                            jobs_.pop_front();
                        }
                        job(stop_.get_token());
                    }
                    if (SUCCEEDED(com)) CoUninitialize();
                });
            }
        } catch (...) {
            close();
            for (auto& thread : threads_) thread.join();
            throw;
        }
    }

    ~WorkQueue() { join(); }

    void join() {
        close();
        for (auto& thread : threads_) if (thread.joinable()) thread.join();
    }

    bool submit(std::function<void(std::stop_token)> job) {
        std::lock_guard lock(mutex_);
        if (closed_ || jobs_.size() >= 32) return false;
        jobs_.push_back(std::move(job));
        ready_.notify_one();
        return true;
    }

    void close() {
        std::lock_guard lock(mutex_);
        closed_ = true;
        stop_.request_stop();
        ready_.notify_all();
    }

    std::stop_token stop_token() const { return stop_.get_token(); }

private:
    std::mutex mutex_;
    std::condition_variable ready_;
    std::deque<std::function<void(std::stop_token)>> jobs_;
    std::vector<std::thread> threads_;
    std::stop_source stop_;
    bool closed_ = false;
};

} // namespace exo::runtime::windows
