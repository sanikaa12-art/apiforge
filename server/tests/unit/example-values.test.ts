import { describe, expect, it } from "vitest";
import { heuristicForEndpoint } from "../../src/modules/ai/heuristic.js";
import type { GeneratedTest } from "../../src/modules/ai/types.js";
import { exampleFromSchema, fillPath, type EndpointDescriptor, type JsonSchema } from "../../src/modules/openapi/parser.js";
import { evaluateAll } from "../../src/modules/testing/assertions.js";

// Every example value must be valid for its own schema. If one field is invalid, an API can
// reject the whole request because of it, and tests about other fields give wrong results.

describe("example strings respect minLength and maxLength", () => {
  it.each<[string, JsonSchema]>([
    ["code", { maxLength: 5 }],
    ["name", { maxLength: 5 }],
    ["name", { minLength: 10 }],
    ["username", { minLength: 8 }],
    ["title", { maxLength: 10 }],
    ["title", { minLength: 20 }],
    ["phone", { maxLength: 10 }],
    ["secret", { format: "password", maxLength: 12 }],
    ["secret", { format: "password", minLength: 20 }],
  ])("%s %j", (field, limits) => {
    const value = exampleFromSchema({ type: "string", ...limits }, field) as string;
    expect(value.length).toBeGreaterThanOrEqual(limits.minLength ?? 1);
    expect(value.length).toBeLessThanOrEqual(limits.maxLength ?? Infinity);
  });

  it("minLength and maxLength both 5: a name cut at a space is still exactly 5 characters", () => {
    // "Jane Doe" is cut to "Jane ", trimmed to "Jane" (4), so it must be padded after trimming.
    const value = exampleFromSchema({ type: "string", minLength: 5, maxLength: 5 }, "name") as string;
    expect(value).toHaveLength(5);
    expect(value).toBe(value.trim()); // no space at the end that an API might remove
  });

  it.each<[string, JsonSchema]>([
    ["contact", { format: "email", maxLength: 15 }], // recognised by format
    ["email", { maxLength: 15 }], // recognised by name
  ])("a short email is still a valid email: %s %j", (field, limits) => {
    const value = exampleFromSchema({ type: "string", ...limits }, field) as string;
    expect(value.length).toBeLessThanOrEqual(15);
    expect(value).toMatch(/^[^\s@]+@[^\s@.]+\.[a-z]{2,}$/); // "jane.doe@exampl" (cut to 15) does not match
  });
  it.each([6, 10])("a very short email (maxLength %i) is a@b.co", (maxLength) => {
    expect(exampleFromSchema({ type: "string", format: "email", maxLength }, "contact")).toBe("a@b.co");
  });
});

describe("example numbers respect minimum and maximum", () => {
  it("minimum and maximum both 5: sends 5", () => {
    expect(exampleFromSchema({ type: "integer", minimum: 5, maximum: 5 }, "n")).toBe(5);
  });

  it.each<[string, JsonSchema]>([
    ["n", { type: "integer", maximum: 0 }],
    ["n", { type: "number", minimum: 0, maximum: 0.3 }],
    ["age", { type: "integer", maximum: 17 }],
    ["age", { type: "integer", minimum: 18, maximum: 25 }],
    ["price", { type: "number", minimum: 50 }],
    ["price", { type: "number", maximum: 10 }],
  ])("%s %j", (field, schema) => {
    const value = exampleFromSchema(schema, field) as number;
    expect(value).toBeGreaterThanOrEqual(schema.minimum ?? -Infinity);
    expect(value).toBeLessThanOrEqual(schema.maximum ?? Infinity);
  });

  it("an integer amount is a whole number", () => {
    expect(Number.isInteger(exampleFromSchema({ type: "integer" }, "amount"))).toBe(true);
  });
});

describe("only real age fields get the age example (30)", () => {
  it.each(["age", "userAge", "user_age"])("%s is an age", (field) => {
    expect(exampleFromSchema({ type: "integer" }, field)).toBe(30);
  });
  it.each(["page", "message", "percentage"])("%s is not an age", (field) => {
    expect(exampleFromSchema({ type: "integer" }, field)).toBe(1);
  });
});

describe("example behaviour that must not change", () => {
  it.each<[string, JsonSchema, unknown]>([
    ["code", { type: "string" }, "sample"],
    ["name", { type: "string", maxLength: 50 }, "Jane Doe"],
    ["email", { type: "string", format: "email" }, "jane.doe@example.com"],
    ["age", { type: "integer", minimum: 18 }, 30],
    ["price", { type: "number" }, 19.99],
    ["code", { type: "string", maxLength: 5, example: "AB12" }, "AB12"], // the spec's own example wins
  ])("%s %j -> %j", (field, schema, expected) => {
    expect(exampleFromSchema(schema, field)).toBe(expected);
  });
  it("an exclusive minimum is not used as the example", () => {
    expect(exampleFromSchema({ type: "integer", minimum: 1, exclusiveMinimum: true, maximum: 10 }, "n")).toBeGreaterThan(1);
  });
});

describe("an invalid example must not decide the result of another field's test", () => {
  const endpoint: EndpointDescriptor = {
    id: "POST /users", method: "POST", path: "/users", tags: [], secured: false, parameters: [], responses: {},
    requestBody: {
      required: true,
      contentType: "application/json",
      schema: { type: "object", required: ["code", "age"], properties: { code: { type: "string", maxLength: 5 }, age: { type: "integer", minimum: 18, maximum: 99 } } },
    },
  };
  const { tests } = heuristicForEndpoint(endpoint, { baseUrl: "https://api.example.com", maxPerEndpoint: 25, categories: ["positive", "edge"] });
  const find = (name: string) => tests.find((t) => t.name.includes(name))!;

  type Api = (body: { code: string; age: number }) => number; // returns the response status
  const correctApi: Api = ({ code, age }) => (code.length <= 5 && age >= 18 && age <= 99 ? 201 : 422);
  const apiWithoutAgeCheck: Api = ({ code }) => (code.length <= 5 ? 201 : 422);

  /** Sends the generated test to a simulated API and reports what APIForge would show. */
  const run = (test: GeneratedTest, api: Api) => {
    const status = api(JSON.parse(test.body!));
    const passed = evaluateAll(test.assertions, { status, headers: {}, body: "{}", durationMs: 1 }).every((r) => r.passed);
    return { status, result: passed ? "passed" : "failed" };
  };

  it("age 17: the generated test FAILS on an API with no age validation, exposing the bug", () => {
    const test = find('"age" below minimum (17)');
    expect(JSON.parse(test.body!).age).toBe(17);
    expect(run(test, apiWithoutAgeCheck)).toEqual({ status: 201, result: "failed" });
  });
  it("age 100: the generated test FAILS on an API with no age validation, exposing the bug", () => {
    expect(run(find('"age" above maximum (100)'), apiWithoutAgeCheck)).toEqual({ status: 201, result: "failed" });
  });
  it("age 17: the generated test passes on a correct API", () => {
    expect(run(find('"age" below minimum (17)'), correctApi)).toEqual({ status: 422, result: "passed" });
  });
  it.each(["happy path", '"age" exactly at limit (18)', '"age" exactly at limit (99)'])("%s passes on a correct API", (name) => {
    expect(run(find(name), correctApi)).toEqual({ status: 201, result: "passed" });
  });
});

describe("path and query parameters use valid examples too", () => {
  const endpoint: EndpointDescriptor = {
    id: "GET /coupons/{code}", method: "GET", path: "/coupons/{code}", tags: [], secured: false, responses: {},
    parameters: [
      { name: "code", in: "path", required: true, schema: { type: "string", maxLength: 5 } },
      { name: "size", in: "query", required: true, schema: { type: "integer", minimum: 5, maximum: 5 } },
    ],
  };
  it("path: code has at most 5 characters", () => {
    expect(fillPath(endpoint).replace("/coupons/", "").length).toBeLessThanOrEqual(5);
  });
  it("query: size is 5", () => {
    const { tests } = heuristicForEndpoint(endpoint, { baseUrl: "", maxPerEndpoint: 25, categories: ["positive"] });
    expect(tests[0]!.queryParams).toEqual([{ key: "size", value: "5", enabled: true }]);
  });
});
