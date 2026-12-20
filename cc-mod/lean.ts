// Command Code mod used by Mâché for design requests. It drops what a design request never needs and that
// costs latency on every call: the coding-agent system prompt (~7k tokens) and the tool schemas (~7k tokens).
// Mâché's own design prompt travels in the user turn, so the model still gets every design instruction.
import type { ModApi } from '@commandcode/harness';

export default function (cmd: ModApi): void {
  cmd.setActiveTools([]);
  cmd.hooks({
    transformSystemPrompt: () =>
      'You are the design engine of Mâché, a design canvas. Follow the instructions in the user message exactly and answer with the requested JSON only.',
  });
}
