import { describe, expect, it } from "vitest";
import { ExternalSummarySchema } from "../types.js";
import { formatSplynxComment, formatWhatsAppCaption } from "../format/external.js";

const summary = ExternalSummarySchema.parse({
  headline: "Router replaced",
  what_was_done: "Replaced the router and tested with the customer.",
});
const task = { id: 14967, title: "Router replacement", address: "138 Main Rd" };

describe("checked_by rendering", () => {
  it("Splynx comment shows the checker only when set", () => {
    expect(formatSplynxComment(summary, "lorenzo", false, [], "", "Lorenzo")).toContain(
      "Checked by Lorenzo",
    );
    expect(formatSplynxComment(summary, "lorenzo", false, [], "", null)).not.toContain(
      "Checked by",
    );
  });

  it("WhatsApp caption shows the checker bullet", () => {
    const caption = formatWhatsAppCaption(summary, task, "lorenzo", "https://x", null, null, [], "CP");
    expect(caption).toContain("• Checked by: *CP*");
  });
});
