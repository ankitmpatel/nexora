import { describe, it, expect } from "vitest";
import { renderToString } from "react-dom/server";
import { LocalTime, TimeAgo } from "@/components/Time";

describe("time components", () => {
  // The server render is what the browser hydrates against: it must not depend on the clock,
  // the locale or the time zone, or React reports a hydration mismatch.
  it("render the same fixed text on the server whatever the locale or clock", () => {
    const ts = Date.UTC(2026, 11, 5, 9, 30);
    const html = renderToString(
      <p>
        <TimeAgo ts={ts} /> | <TimeAgo ts={Date.now() - 5000} /> | <TimeAgo ts={null} empty="never" /> | <LocalTime ts={ts} /> | <LocalTime ts={ts} format="date" />
      </p>,
    );
    const today = new Date().toISOString().slice(0, 10);
    expect(html).toContain(`<time dateTime="2026-12-05T09:30:00.000Z">2026-12-05</time>`);
    expect(html).toContain(`>${today}</time>`);
    expect(html).toContain("never");
    expect(html).toContain(">2026-12-05 09:30 UTC</time>");
    expect(html).not.toMatch(/ago|title=/);
  });
});
