import { describe, it, expect } from "vitest";
import { parseYamlDocument } from "../src/import/yaml";
describe("import YAML parser", () => {
  it("parses quoted flow keys, nested flow collections, and trailing commas", () => {
    const doc = parseYamlDocument('env: { "a:b": "x", "c,d": [1, 2,], nested: { k: "v" }, url: https://x/y }\n');
    expect(doc).toEqual({ env: { "a:b": "x", "c,d": [1, 2], nested: { k: "v" }, url: "https://x/y" } });
  });
  it("parses multiline flow collections in mappings and sequence items", () => {
    const text = [
      "mcpServers:",
      "  - name: multi",
      "    command: npx",
      "    args: [",
      "      -y,",
      "      srv",
      "    ]",
      "    env: {",
      "      A: \"1\",",
      "      B: \"2\"",
      "    }",
    ].join("\n");
    expect(parseYamlDocument(text)).toEqual({
      mcpServers: [{ name: "multi", command: "npx", args: ["-y", "srv"], env: { A: "1", B: "2" } }],
    });
  });
  it("parses only the first YAML document and supports quoted mapping keys", () => {
    expect(parseYamlDocument("---\n\"a:b\": 1\n...\nsecond: 2\n")).toEqual({ "a:b": 1 });
    expect(parseYamlDocument("first: 1\n---\nsecond: 2\n")).toEqual({ first: 1 });
  });
});