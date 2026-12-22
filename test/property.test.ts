import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { disableInContent, enableInContent, isDisabledContent } from "../src/agent-file-toggle.js";

const word = fc.stringMatching(/^[a-zA-Z0-9]+$/);

describe("agent file toggle properties", () => {
  it("disables and re-enables an enabled agent file without changing it", () => {
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 4 }),
        fc.array(word, { minLength: 1, maxLength: 6 }),
        (nameWords, bodyWords) => {
          const source = `---\nname: ${nameWords.join("-")}\ndescription: ${bodyWords.join(" ")}\n---\n\n${bodyWords.join(" ")}.\n`;
          const disabled = disableInContent(source);
          expect(disabled.outcome).toBe("disabled");
          expect(isDisabledContent(disabled.content)).toBe(true);
          const enabled = enableInContent(disabled.content);
          expect(enabled.changed).toBe(true);
          expect(enabled.content).toBe(source);
        },
      ),
    );
  });
});
