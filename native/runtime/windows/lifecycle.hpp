#pragma once

#include <chrono>
#include <optional>

namespace exo::runtime::windows {

// Deadline decisions do not depend on pending work reaching a cancellation
// checkpoint. A stalled initialization callback or COM read is still bounded
// by the host's explicit abnormal-exit policy while its UI pump is responsive.
class LifecycleDeadlines {
public:
    using Clock = std::chrono::steady_clock;

    void begin_startup(Clock::time_point now) { startup_ = now + std::chrono::seconds(30); }
    void startup_complete() { startup_.reset(); }
    void begin_shutdown(Clock::time_point now) {
        startup_.reset();
        if (!shutdown_) shutdown_ = now + std::chrono::seconds(10);
    }
    bool startup_expired(Clock::time_point now) const { return startup_ && now >= *startup_; }
    bool shutdown_expired(Clock::time_point now) const { return shutdown_ && now >= *shutdown_; }

private:
    std::optional<Clock::time_point> startup_;
    std::optional<Clock::time_point> shutdown_;
};

} // namespace exo::runtime::windows
