import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "./button";

describe("Button pending state", () => {
  it("disables and announces busy with pending label", () => {
    render(
      <Button pending pendingLabel="Saving…">
        Save
      </Button>,
    );

    const button = screen.getByRole("button", { name: /Saving/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveTextContent("Saving…");
  });

  it("keeps children when pending without a label", () => {
    render(<Button pending>Save</Button>);
    expect(screen.getByRole("button", { name: /Save/i })).toBeDisabled();
  });
});
