// Minimal, dependency-free XML helpers for the XMPP-over-WebSocket (RFC 7395)
// subset that the Fortnite client speaks. Not a general purpose XML parser.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  content: string;
}

const TOKEN =
  /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/)?([A-Za-z_][\w:.\-]*)((?:\s+[\w:.\-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/)?>|([^<]+)/g;
const ATTR = /([\w:.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// The Fortnite client does not decode &quot; inside text nodes, so only the
// three characters that are structurally required are escaped there.
export function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR.exec(source)) !== null) {
    attrs[match[1]] = unescapeXml(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

// Parses the first top-level element of `input`. Returns null when the input
// holds no element. Unclosed elements (e.g. a bare <stream:stream>) are
// returned as-is, which is what the opening handshake needs.
export function parseXml(input: string): XmlNode | null {
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;

  TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(input)) !== null) {
    const [, closing, name, attrSource, selfClosing, text] = match;

    if (text !== undefined) {
      const top = stack[stack.length - 1];
      if (top) top.content += unescapeXml(text);
      continue;
    }
    if (!name) continue; // declaration or comment

    if (closing) {
      // Pop up to the matching open tag; tolerate stray closers.
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const node: XmlNode = {
      name,
      attrs: parseAttrs(attrSource ?? ""),
      children: [],
      content: "",
    };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else if (!root) root = node;

    if (!selfClosing) stack.push(node);
  }

  return root;
}

export function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((entry) => entry.name === name);
}

export function build(
  name: string,
  attrs: Record<string, string | undefined> = {},
  inner = ""
): string {
  let out = "<" + name;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    out += " " + key + '="' + escapeAttr(value) + '"';
  }
  return inner === "" ? out + "/>" : out + ">" + inner + "</" + name + ">";
}

export function text(name: string, content: string): string {
  return "<" + name + ">" + escapeText(content) + "</" + name + ">";
}
