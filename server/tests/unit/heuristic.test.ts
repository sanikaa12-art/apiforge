import { describe, expect, it } from "vitest";
import { heuristicForEndpoint, pickBalanced } from "../../src/modules/ai/heuristic.js";
import { aiStatus, generateTests } from "../../src/modules/ai/ai.service.js";
import type { EndpointDescriptor } from "../../src/modules/openapi/parser.js";
import type { GeneratedTest, GenerationOptions } from "../../src/modules/ai/types.js";

const all: GenerationOptions["categories"] = ["positive", "negative", "edge", "validation", "security"];
const opts = (max = 50): GenerationOptions => ({ baseUrl: "https://api.example.com", maxPerEndpoint: max, categories: all });

const createUser: EndpointDescriptor = {
  id: "POST /orgs/{orgId}/users",
  method: "POST",
  path: "/orgs/{orgId}/users",
  summary: "Create user",
  tags: [],
  secured: true,
  parameters: [
    { name: "orgId", in: "path", required: true, schema: { type: "integer" } },
    { name: "dryRun", in: "query", required: true, schema: { type: "boolean" } },
  ],
  requestBody: {
    required: true,
    contentType: "application/json",
    schema: {
      type: "object",
      required: ["email", "name", "role"],
      properties: {
        email: { type: "string", format: "email" },
        name: { type: "string", minLength: 1, maxLength: 50 },
        role: { type: "string", enum: ["admin", "member"] },
        age: { type: "integer", minimum: 0, maximum: 150 },
      },
    },
  },
  responses: { "201": { description: "Created" }, "400": { description: "Bad request" } },
};

describe("rule-based generator", () => {
  const { tests } = heuristicForEndpoint(createUser, opts());
  const names = tests.map((t) => t.name);

  it("covers enum, format, query, path and boundary rules", () => {
    expect(names).toContain('Rejects value outside enum for "role"');
    expect(names).toContain('Rejects invalid email in "email"');
    expect(names).toContain('Rejects missing required query parameter "dryRun"');
    expect(names).toContain('Traversal/injection in path parameter "orgId"');
    expect(names).toContain('"name" exactly at maxLength (50 chars) is accepted');
    expect(names).toContain('"name" just over maxLength (51 chars)');
    expect(names).toContain('"age" above maximum (151)');
  });

  it("produces runnable requests with bodies that differ from the happy path", () => {
    const happy = tests.find((t) => t.category === "positive")!;
    const enumCase = tests.find((t) => t.name.includes("outside enum"))!;
    expect(JSON.parse(happy.body!).role).toMatch(/admin|member/);
    expect(JSON.parse(enumCase.body!).role).toBe("__not_an_allowed_value__");
    const missingQuery = tests.find((t) => t.name.includes("missing required query"))!;
    expect(missingQuery.queryParams.some((q) => q.key === "dryRun")).toBe(false);
    expect(tests.find((t) => t.name.includes("Traversal"))!.url).toContain("..%2F");
  });

  it("keeps category coverage when the limit is small", () => {
    const small = heuristicForEndpoint(createUser, opts(5)).tests;
    expect(small).toHaveLength(5);
    expect(new Set(small.map((t) => t.category))).toEqual(new Set(all));
  });

  it("pickBalanced drops duplicate names", () => {
    const t = (name: string, category: GeneratedTest["category"]) => ({ name, category }) as GeneratedTest;
    expect(pickBalanced([t("a", "edge"), t("a", "edge"), t("b", "positive")], 10).map((x) => x.name)).toEqual(["b", "a"]);
  });
});

describe("minLength boundaries", () => {
  const rejected = [{ type: "status", operator: "in", expected: [400, 422] }];
  const accepted = [{ type: "status", operator: "lessThan", expected: 400 }];
  /** Generates tests for one string field "code" and returns [length sent, assertions] for each minLength test. */
  const minLengthCases = (code: { minLength: number; maxLength?: number }) => {
    const endpoint: EndpointDescriptor = {
      id: "POST /codes", method: "POST", path: "/codes", tags: [], secured: false, parameters: [], responses: {},
      requestBody: { required: true, contentType: "application/json", schema: { type: "object", required: ["code"], properties: { code: { type: "string", ...code } } } },
    };
    return heuristicForEndpoint(endpoint, opts())
      .tests.filter((t) => t.category === "edge" && t.name.includes("minLength"))
      .map((t) => [JSON.parse(t.body!).code.length, t.assertions]);
  };

  it("minLength 3: rejects 2 characters, accepts 3", () => {
    expect(minLengthCases({ minLength: 3 })).toEqual([[2, rejected], [3, accepted]]);
  });
  it("minLength 1: rejects 0 characters, accepts 1", () => {
    expect(minLengthCases({ minLength: 1 })).toEqual([[0, rejected], [1, accepted]]);
  });
  it("minLength 0: accepts 0, with no negative-length test", () => {
    expect(minLengthCases({ minLength: 0 })).toEqual([[0, accepted]]);
  });
  it("minLength and maxLength both 3: rejects 2 characters, accepts 3", () => {
    expect(minLengthCases({ minLength: 3, maxLength: 3 })).toEqual([[2, rejected], [3, accepted]]);
  });
});

describe("minimum/maximum boundaries", () => {
  const rejected = [{ type: "status", operator: "in", expected: [400, 422] }];
  const accepted = [{ type: "status", operator: "lessThan", expected: 400 }];
  /** Generates tests for one integer field "n" and returns [value sent, assertions] for each edge test, lowest value first. */
  const rangeCases = (n: Record<string, unknown>) => {
    const endpoint: EndpointDescriptor = {
      id: "POST /items", method: "POST", path: "/items", tags: [], secured: false, parameters: [], responses: {},
      requestBody: { required: true, contentType: "application/json", schema: { type: "object", required: ["n"], properties: { n: { type: "integer", ...n } } } },
    };
    return heuristicForEndpoint(endpoint, opts())
      .tests.filter((t) => t.category === "edge")
      .map((t) => [JSON.parse(t.body!).n, t.assertions])
      .sort((a, b) => a[0] - b[0]);
  };

  it("only minimum 18: rejects 17, accepts 18", () => {
    expect(rangeCases({ minimum: 18 })).toEqual([[17, rejected], [18, accepted]]);
  });
  it("only maximum 10: accepts 10, rejects 11", () => {
    expect(rangeCases({ maximum: 10 })).toEqual([[10, accepted], [11, rejected]]);
  });
  it("minimum 1 and maximum 10: rejects 0 and 11, accepts 1 and 10", () => {
    expect(rangeCases({ minimum: 1, maximum: 10 })).toEqual([[0, rejected], [1, accepted], [10, accepted], [11, rejected]]);
  });
  it("minimum and maximum both 5: tests 5 only once", () => {
    expect(rangeCases({ minimum: 5, maximum: 5 })).toEqual([[4, rejected], [5, accepted], [6, rejected]]);
  });
  it("does not expect an exclusive limit itself to be accepted", () => {
    expect(rangeCases({ minimum: 1, exclusiveMinimum: true, maximum: 10, exclusiveMaximum: true })).toEqual([[0, rejected], [11, rejected]]);
  });
});

describe("AI service without a paid provider", () => {
  it("uses the local generator by default and reports no paid dependency", async () => {
    expect(aiStatus()).toMatchObject({ provider: "heuristic", model: null });
    const r = await generateTests([createUser], opts(10));
    expect(r.provider).toBe("heuristic");
    expect(r.tests.length).toBe(10);
    expect(r.validationGaps.length).toBeGreaterThanOrEqual(0);
  });
});
