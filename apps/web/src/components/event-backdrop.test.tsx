import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import EventBackdrop from "@/components/event-backdrop";

describe("EventBackdrop", () => {
  it("loads remote event art directly from its host, bypassing /_next/image", () => {
    const src = "https://s1.ticketm.net/dam/a/abc/hero_RETINA_LANDSCAPE_16_9.jpg";
    const { container } = render(<EventBackdrop src={src} />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(src);
    expect(img?.getAttribute("srcset")).toBeNull();
    expect(img?.getAttribute("loading")).toBe("lazy");
    expect(img?.getAttribute("alt")).toBe("");
  });

  it("keeps local assets on the image optimizer", () => {
    const { container } = render(<EventBackdrop src="/proyecto-uno-live.jpg" />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("/_next/image?url=%2Fproyecto-uno-live.jpg");
  });

  it("renders nothing without a src", () => {
    const { container } = render(<EventBackdrop src={null} />);
    expect(container.firstChild).toBeNull();
  });
});
