(() => {
  const pending = new Map();
  const watchers = new Set();
  let sequence = 0;
  function request(action, values) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      window.ipc.postMessage(JSON.stringify({ id, action, values }));
    });
  }
  Object.defineProperty(window, '__magtionDeliver', { value: event => {
    if ('id' in event) {
      const listener = pending.get(event.id);
      if (!listener) return;
      pending.delete(event.id);
      if (event.error) listener.reject(new Error(event.error));
      else listener.resolve(event.result);
    } else {
      for (const listener of watchers) listener(event.update);
    }
  } });
  Object.defineProperty(window, 'magtion', { value: Object.freeze({
    ready: () => request('init'),
    send: request,
    watch: listener => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    drag: (phase, detail) => window.ipc.postMessage(JSON.stringify({
      action: 'drag', values: { phase, ...detail }
    }))
  }) });
})();
