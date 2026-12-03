import { describe, expect, it, vi } from "vitest";

const agentCtor = vi.hoisted(() => vi.fn());
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  class ToolLoopAgent {
    constructor(settings: unknown) {
      agentCtor(settings);
    }
  }
  return { ...actual, ToolLoopAgent, isStepCount: (n: number) => ({ stepCount: n }) };
});
vi.mock("@ai-sdk/openai", () => ({ openai: (id: string) => ({ modelId: id }) }));

import { createAssistantAgent } from "@/lib/assistant/agent";
import { SCHEMA_REFERENCE } from "@/lib/assistant/schema-reference";
import type { AppProfile } from "@/lib/auth-types";

function profile(overrides: Partial<AppProfile>): AppProfile {
  return {
    id: "u1",
    full_name: "Amina Bello",
    role: "mda_user",
    memberships: [],
    facilityAssignments: [],
    ...overrides,
  } as AppProfile;
}

function build(p: AppProfile) {
  agentCtor.mockClear();
  createAssistantAgent({ supabase: {} as never, profile: p });
  return agentCtor.mock.calls[0][0] as {
    model: { modelId: string };
    instructions: string;
    tools: Record<string, unknown>;
    stopWhen: unknown;
  };
}

describe("createAssistantAgent", () => {
  it("wires the model, all tools and a 15-step limit", () => {
    const settings = build(profile({ role: "admin" }));
    expect(settings.model).toEqual({ modelId: "gpt-5.1" });
    expect(settings.stopWhen).toEqual({ stepCount: 15 });
    expect(Object.keys(settings.tools).sort()).toEqual(
      [
        "compareComponents",
        "generateReport",
        "getMdaPerformance",
        "getOverview",
        "getProgrammePerformance",
        "listExceptions",
        "queryDatabase",
        "renderChart",
      ].sort(),
    );
  });

  it("describes a statewide admin and embeds the schema and today's date", () => {
    const { instructions } = build(profile({ role: "admin" }));
    expect(instructions).toContain("Name: Amina Bello");
    expect(instructions).toContain("(admin)");
    expect(instructions).toContain("Data scope: all MDAs statewide.");
    expect(instructions).toContain(`Today's date: ${new Date().toISOString().slice(0, 10)}`);
    expect(instructions).toContain(SCHEMA_REFERENCE);
    expect(instructions).toContain("SQL aggregate functions (sum/avg in select) are NOT available");
    expect(instructions).not.toContain("MDA memberships:");
  });

  it("lists memberships and facility assignments, falling back to ids", () => {
    const { instructions } = build(
      profile({
        full_name: null,
        role: "mda_user",
        memberships: [
          { mda_id: "m1", membership_role: "expenditure_submitter", mdas: { name: "PHCMB" } },
          { mda_id: "m2", membership_role: "viewer", mdas: null },
        ] as never,
        facilityAssignments: [
          { facility_id: "f1", mda_id: "m1", facilities: { name: "Dala PHC" }, mdas: { name: "PHCMB" } },
          { facility_id: "f2", mda_id: "m9", facilities: null, mdas: null },
        ] as never,
      }),
    );
    expect(instructions).toContain("Name: Unknown");
    expect(instructions).not.toContain("Data scope: all MDAs statewide.");
    expect(instructions).toContain("MDA memberships: PHCMB (expenditure submitter); m2 (viewer)");
    expect(instructions).toContain("Facility assignments: Dala PHC under PHCMB; f2 under m9");
  });

  it("treats reviewers as statewide", () => {
    expect(build(profile({ role: "reviewer" })).instructions).toContain("Data scope: all MDAs statewide.");
  });
});
