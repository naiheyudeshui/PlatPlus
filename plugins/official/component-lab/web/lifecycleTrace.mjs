const MAX_EVENTS = 200;

export function createLifecycleTrace({ limit = MAX_EVENTS, clock = () => Date.now() } = {}) {
  const events = [];
  const record = (event) => {
    const item = Object.freeze({ timestamp: clock(), ...event });
    events.push(item);
    if (events.length > limit) events.splice(0, events.length - limit);
    return item;
  };
  return {
    record,
    snapshot: () => events.map(item => ({ ...item })),
    clear: () => { events.length = 0; },
  };
}
