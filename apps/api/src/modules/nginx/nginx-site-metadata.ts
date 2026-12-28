import { isIP } from 'node:net';

const lexer =
  /\s+|#[^\r\n]*|"(?:(?:\\[\s\S])|[^"\\])*"|'(?:(?:\\[\s\S])|[^'\\])*'|[{};]|(?:\\[\s\S]|[^\s#{};"'\\])+/y;

type Listener = { address: string | null; port: number; tls: boolean; default: boolean };
type Site = { names: string[]; listeners: Listener[]; hasIncludes: boolean };

function listener(value: string, flags: string[]): Listener | null {
  const match = /^(?:(\[[a-fA-F0-9:.]+\]|\*|[A-Za-z0-9.-]+):)?([0-9]{1,5})$/.exec(value);
  if (!match) return null;
  let address = match[1] ?? null;
  if (address?.startsWith('[')) {
    address = address.slice(1, -1);
    if (isIP(address) !== 6) return null;
  }
  const port = Number(match[2]);
  if (port < 1 || port > 65_535) return null;
  return { address, port, tls: flags.includes('ssl'), default: flags.includes('default_server') };
}

export function declaredSite(source: string): Site | null {
  const blocks: string[] = [];
  const words: string[] = [];
  let site: Site | null = null;
  let servers = 0;
  let offset = 0;
  while (offset < source.length) {
    lexer.lastIndex = offset;
    const match = lexer.exec(source);
    if (!match) return null;
    const token = match[0];
    offset = lexer.lastIndex;
    if (/^[\s#]/.test(token)) continue;

    if (token === '{') {
      const directive = words[0];
      if (!directive || blocks.length >= 24) return null;
      if (directive === 'server' && !blocks.length) {
        if (++servers > 1 || words.length !== 1) return null;
        site = { names: [], listeners: [], hasIncludes: false };
      }
      blocks.push(directive);
      words.length = 0;
    } else if (token === '}') {
      if (words.length || !blocks.pop()) return null;
    } else if (token === ';') {
      const [directive, ...args] = words;
      if (!directive) return null;
      if (site && blocks[0] === 'server') {
        if (directive === 'include') site.hasIncludes = true;
        if (blocks.length === 1 && directive === 'server_name') {
          const names = args.filter(
            (name) => name.length <= 253 && /^(?:_|(?:\*\.)?[A-Za-z0-9.-]+(?:\.\*)?)$/.test(name),
          );
          site.names = [...new Set([...site.names, ...names])].slice(0, 20);
        }
        if (blocks.length === 1 && directive === 'listen' && args[0]) {
          const value = listener(args[0], args.slice(1));
          if (value && site.listeners.length < 20) site.listeners.push(value);
        }
      }
      words.length = 0;
    } else {
      words.push(/^["']/.test(token) ? token.slice(1, -1) : token);
      if (words.length > 256) return null;
    }
  }
  return !blocks.length && !words.length ? site : null;
}
