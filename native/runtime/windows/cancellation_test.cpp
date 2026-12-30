#include "cancellation.hpp"
#include "lifecycle.hpp"

#include <atomic>
#include <array>
#include <iostream>
#include <thread>

using namespace exo::runtime;
using namespace exo::runtime::windows;

namespace {

int checks = 0;
void expect(bool success, const char* message) {
    ++checks;
    if (!success) throw std::runtime_error(message);
}

template <class Function>
void rejects(Function operation, int status, const char* message) {
    try { operation(); }
    catch (const Error& error) { expect(error.status == status, message); return; }
    throw std::runtime_error(message);
}

} // namespace

int main() {
    try {
        std::stop_source host;
        CancellationRegistry registry(2);
        auto first = registry.create("881fa8c1-3a93-442a-9860-832231834aff", host.get_token());
        auto second = registry.create("second", host.get_token());
        expect(registry.active_count() == 2, "Live operations occupy bounded slots");
        rejects([&] { registry.create("second", host.get_token()); }, 409, "Duplicate live identities are rejected");
        rejects([&] { registry.create("third", host.get_token()); }, 503, "Admission fails when live capacity is full");
        expect(!registry.cancel("missing"), "Unknown cancellation does not fabricate a live operation");
        expect(registry.cancel("second"), "Known operation acknowledges a stop request");
        expect(second->source.stop_requested(), "Native cancellation reaches the operation's token");
        expect(!first->source.stop_requested(), "Canceling one operation does not cancel another");
        second.reset();
        auto third = registry.create("third", host.get_token());
        expect(registry.active_count() == 2, "Completed operations are reclaimed on admission");
        auto stream_owner = first;
        first.reset();
        expect(registry.cancel("881fa8c1-3a93-442a-9860-832231834aff"), "A stream retains cancellation after its response is delivered");
        stream_owner.reset();
        expect(!registry.cancel("881fa8c1-3a93-442a-9860-832231834aff"), "Releasing the final stream releases its request identity");
        std::atomic<int> stop_notifications{0};
        std::stop_callback notification(third->source.get_token(), [&] { ++stop_notifications; });
        std::thread shutdown([&] { host.request_stop(); });
        shutdown.join();
        expect(stop_notifications == 1 && third->source.stop_requested(), "Host teardown propagates through a cross-thread stop callback");
        auto late = registry.create("late", host.get_token());
        expect(late->source.stop_requested(), "Requests after host stop are already canceled");
        third.reset();
        late.reset();
        expect(registry.active_count() == 0, "No operation survives its final owner");
        for (const auto& id : std::array<std::string, 5>{"", "contains space", "line\nbreak", "slash/path", std::string(65, 'a')}) {
            rejects([&] { registry.cancel(id); }, 400, "Malformed identities are rejected");
        }
        auto unindexed = registry.create("", host.get_token());
        expect(unindexed->source.stop_requested() && registry.active_count() == 0, "Ordinary resources consume no cancellation slots");
        using namespace std::chrono_literals;
        const auto started = LifecycleDeadlines::Clock::time_point{};
        LifecycleDeadlines startup;
        startup.begin_startup(started);
        expect(!startup.startup_expired(started + 29s), "Initialization is allowed its declared budget");
        expect(startup.startup_expired(started + 30s), "A missing initialization callback reaches its deadline");
        startup.startup_complete();
        expect(!startup.startup_expired(started + 60s), "Successful initialization clears only the startup deadline");
        LifecycleDeadlines closing_during_init;
        closing_during_init.begin_startup(started);
        closing_during_init.begin_shutdown(started + 1s);
        expect(!closing_during_init.shutdown_expired(started + 10s), "Closing during initialization receives a shutdown budget");
        expect(closing_during_init.shutdown_expired(started + 11s), "Missing initialization callback cannot postpone shutdown forever");
        closing_during_init.begin_shutdown(started + 9s);
        expect(closing_during_init.shutdown_expired(started + 11s), "Repeated close requests cannot extend the deadline");
        closing_during_init.startup_complete();
        expect(closing_during_init.shutdown_expired(started + 11s), "Late initialization cannot clear a stalled-work shutdown deadline");
        std::cout << checks << " native cancellation and lifecycle contracts passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
