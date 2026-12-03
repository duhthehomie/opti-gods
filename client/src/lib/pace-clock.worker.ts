// Uncapped frame clock (5.2.159). The page asks "wake me in N ms"; this worker sleeps on a timer until
// about 4 ms before, waits out the rest on its own thread, then answers with how late it was (ms).
// Before, the last 6 ms were waited out on the page's main thread; at 8x (a step every 4.2 ms) that
// thread never rested, and it is the same thread that receives the Xbox video.
let timer: ReturnType<typeof setTimeout> | undefined;
self.onmessage = (e: MessageEvent<{ wait: number }>) => {
  clearTimeout(timer);
  const wait = Math.max(0, e.data.wait);
  const due = performance.now() + wait;
  const finish = () => {
    while (performance.now() < due) { /* precise wait, on this worker thread only */ }
    (self as unknown as Worker).postMessage(performance.now() - due);
  };
  if (wait - 4 >= 1) timer = setTimeout(finish, wait - 4); else finish();
};
