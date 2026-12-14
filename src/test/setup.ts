import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
});

vi.mock("radix-ui", () => {
  const React = require("react") as typeof import("react");

  function element(tag: string, displayName: string) {
    const Comp = React.forwardRef(({ children, ...props }: { children?: React.ReactNode }, ref) =>
      React.createElement(tag, { ...props, ref, "data-radix": displayName }, children),
    );
    Comp.displayName = displayName;
    return Comp;
  }

  function primitive(name: string) {
    return {
      Provider: element("div", `${name}.Provider`),
      Root: element("div", `${name}.Root`),
      Trigger: element("button", `${name}.Trigger`),
      Portal: element("div", `${name}.Portal`),
      Overlay: element("div", `${name}.Overlay`),
      Content: element("div", `${name}.Content`),
      Title: element("h2", `${name}.Title`),
      Description: element("p", `${name}.Description`),
      Close: element("button", `${name}.Close`),
      Action: element("button", `${name}.Action`),
      Cancel: element("button", `${name}.Cancel`),
      Label: element("label", `${name}.Label`),
      Arrow: element("div", `${name}.Arrow`),
      Image: element("img", `${name}.Image`),
      Fallback: element("span", `${name}.Fallback`),
      Group: element("div", `${name}.Group`),
      Item: element("div", `${name}.Item`),
      CheckboxItem: element("div", `${name}.CheckboxItem`),
      RadioGroup: element("div", `${name}.RadioGroup`),
      RadioItem: element("div", `${name}.RadioItem`),
      ItemIndicator: element("span", `${name}.ItemIndicator`),
      Separator: element("div", `${name}.Separator`),
      Sub: element("div", `${name}.Sub`),
      SubTrigger: element("button", `${name}.SubTrigger`),
      SubContent: element("div", `${name}.SubContent`),
      CollapsibleTrigger: element("button", `${name}.CollapsibleTrigger`),
      CollapsibleContent: element("div", `${name}.CollapsibleContent`),
      Viewport: element("div", `${name}.Viewport`),
    };
  }

  return new Proxy(
    {
      Slot: { Root: "button" },
      AlertDialog: primitive("AlertDialog"),
      Dialog: primitive("Dialog"),
      Label: { Root: element("label", "Label.Root") },
      Separator: { Root: element("div", "Separator.Root") },
      Tooltip: primitive("Tooltip"),
      DropdownMenu: primitive("DropdownMenu"),
      Collapsible: primitive("Collapsible"),
      Avatar: primitive("Avatar"),
      Sheet: primitive("Sheet"),
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target];
        if (typeof prop === "symbol") return undefined;
        return primitive(String(prop));
      },
    },
  );
});
