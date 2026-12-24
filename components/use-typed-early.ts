import { useEffect, useRef, type RefObject } from "react";

/** A box a person may type in before the page's own code is in: what they
 *  typed by then is taken as it stands. */
export function useTypedEarly(take: (value: string) => void): RefObject<HTMLTextAreaElement | null> {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const latest = useRef(take);
  useEffect(() => {
    queueMicrotask(() => box.current?.value && latest.current(box.current.value));
  }, []);
  return box;
}
