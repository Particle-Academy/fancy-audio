type Listener<T> = (value: T) => void;
interface Entry<T> {
  listener: Listener<T>;
  active: boolean;
}

/**
 * Subscribing and unsubscribing during dispatch is safe: a listener removed
 * during dispatch is not called again, one added is first called for the next
 * event, and one that throws does not stop the others.
 */
export class Emitter<Events extends object> {
  private lists: { [K in keyof Events]?: readonly Entry<Events[K]>[] } = {};

  on<K extends keyof Events>(type: K, listener: Listener<Events[K]>): () => void {
    if (typeof listener !== "function") throw new TypeError("fancy-audio: a listener must be a function.");
    const entry: Entry<Events[K]> = { listener, active: true };
    // Lists are replaced, never changed, so a running dispatch keeps its own.
    this.lists[type] = [...(this.lists[type] ?? []), entry];
    return () => {
      if (!entry.active) return;
      entry.active = false;
      this.lists[type] = this.lists[type]?.filter((e) => e !== entry);
    };
  }

  emit<K extends keyof Events>(type: K, value: Events[K]): void {
    const list = this.lists[type];
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry.active) continue;
      try {
        entry.listener(value);
      } catch (error) {
        // Surface it as an uncaught error without breaking the audio callback.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}
