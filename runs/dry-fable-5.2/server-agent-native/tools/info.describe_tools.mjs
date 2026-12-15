import { infoDocument } from '../lib/info.mjs';

export default {
  name: 'info.describe_tools',
  title: 'List every agent-native tool with inputs, outputs and an example',
  readOnly: true,
  description: 'Returns the same content as the /agent-native/info page: every tool, what it does, its inputs and outputs, whether it writes, which friction it removes, and an example call with placeholder values. Call this first.',
  friction: 'Discoverability: an agent told only that the Info page exists can get the whole toolset in one call, in JSON.',
  inputSchema: { type: 'object', properties: { tool: { type: 'string', description: 'Optional: return only the tool with this exact name.' } }, additionalProperties: false },
  output: 'The Info document: how_to_call, conventions and tools[] (name, title, read_only, description, removes_friction, inputs, outputs, example).',
  example: {},
  async handler(args, ctx) {
    const doc = infoDocument(ctx.tools);
    if (args.tool) {
      const one = doc.tools.filter((t) => t.name === args.tool);
      if (!one.length) return { ...doc, tools: [], note: `No tool named "${args.tool}". Known tools: ${doc.tools.map((t) => t.name).join(', ')}` };
      return { ...doc, tools: one };
    }
    return doc;
  },
};
