'use strict';

// A TUI often hides the cursor to paint a frame and immediately shows it
// again. Keep the live terminal unchanged and save only a settled cursor.
// Mouse, alternate-screen and all other mode changes must reach disk now.
const withoutCursor = prefix => prefix.replace('\x1b[?25l', '');

function createModeSaves(save, delayMs = 32) {
    const pending = new Set();
    function watch(room) {
        const id = String(room.id);
        let saved, latest, timer;
        function cancel() {
            if (!timer) return;
            clearTimeout(timer);
            timer = null;
            pending.delete(write);
        }
        function write() {
            cancel();
            saved = save(id, latest) ? latest : undefined;
        }
        function changed(prefix) {
            latest = String(prefix || '');
            cancel();
            if (latest === saved) return;
            if (saved !== undefined && withoutCursor(latest) === withoutCursor(saved)) {
                pending.add(write);
                timer = setTimeout(write, delayMs);
                timer.unref();
            } else {
                write();
            }
        }
        room.on('modes', changed);
        room.once('session_end', () => {
            cancel();
            room.removeListener('modes', changed);
        });
        if (typeof room.modePrefix === 'function') changed(room.modePrefix());
    }
    return { watch, flush() { for (const write of pending) write(); } };
}

module.exports = { createModeSaves };
