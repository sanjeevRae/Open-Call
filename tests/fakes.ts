/**
 * Test fakes — re-exports of the production sim modules so tests and
 * the simulate harness exercise exactly the same code.
 */
export { FakePhone, toneFrame16k } from "../src/sim/fakePhone";
export { FakeGeminiSession, toneChunk24k } from "../src/sim/fakeGemini";
