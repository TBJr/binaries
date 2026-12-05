import { describe, expect, it } from "vitest";

import { deliveryJobStageMessage } from "@/lib/queue-api";

describe("deliveryJobStageMessage", () => {
  it("explains pending vs queued vs processing for live delivery", () => {
    expect(deliveryJobStageMessage("pending")).toMatch(/published to the email queue/i);
    expect(deliveryJobStageMessage("queued")).toMatch(/waiting for an email worker/i);
    expect(deliveryJobStageMessage("processing", { simulationOnly: false })).toMatch(/Resend/i);
    expect(deliveryJobStageMessage("delivered")).toMatch(/accepted/i);
    expect(deliveryJobStageMessage("send_failed")).toMatch(/failed/i);
  });
});
