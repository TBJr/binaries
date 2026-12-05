/** @vitest-environment node */
// @ts-nocheck — resolved via vitest `@` alias; not part of the server tsc graph.
import { describe, expect, it } from "vitest";

import {
  contactStatusBadgeVariant,
  contactStatusEditOptions,
  contactStatusLabel,
  initialContactStatusEdit,
} from "@/lib/contact-status";

describe("contact status display", () => {
  it("labels all subscription statuses accurately", () => {
    expect(contactStatusLabel("subscribed")).toBe("Subscribed");
    expect(contactStatusLabel("unsubscribed")).toBe("Unsubscribed");
    expect(contactStatusLabel("pending")).toBe("Pending");
    expect(contactStatusLabel("unknown")).toBe("Unknown");
  });

  it("does not treat unknown or pending as unsubscribed in badges", () => {
    expect(contactStatusBadgeVariant("subscribed")).toBe("default");
    expect(contactStatusBadgeVariant("unsubscribed")).toBe("destructive");
    expect(contactStatusBadgeVariant("unknown")).toBe("secondary");
    expect(contactStatusBadgeVariant("pending")).toBe("secondary");
  });

  it("preserves unknown/pending when opening the edit dialog", () => {
    expect(initialContactStatusEdit("unknown")).toBe("unchanged");
    expect(initialContactStatusEdit("pending")).toBe("unchanged");
    expect(initialContactStatusEdit("subscribed")).toBe("subscribed");
    expect(initialContactStatusEdit("unsubscribed")).toBe("unsubscribed");

    const options = contactStatusEditOptions("unknown");
    expect(options[0]).toEqual({ value: "unchanged", label: "Keep current (Unknown)" });
  });
});
