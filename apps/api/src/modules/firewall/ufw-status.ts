export interface UfwRule {
  to: string;
  from: string;
  action: 'ALLOW' | 'DENY' | 'REJECT' | 'LIMIT';
  direction: 'IN' | 'OUT' | 'FWD';
}

type Policy = { incoming: string; outgoing: string; routed: string };
export type UfwStatus =
  | { state: 'active'; defaults: Policy; rules: UfwRule[] }
  | { state: 'disabled'; defaults: null; rules: [] };

export function parseUfwStatus(report: string): UfwStatus | null {
  const [status, ...lines] = report.trimEnd().split('\n');
  if (status === 'Status: inactive' && lines.length === 0)
    return { state: 'disabled', defaults: null, rules: [] };
  if (status !== 'Status: active') return null;

  const defaults = lines[1]?.match(
    /^Default: (allow|deny|reject) \(incoming\), (allow|deny|reject) \(outgoing\), (allow|deny|reject|disabled) \(routed\)$/,
  );
  const [, incoming, outgoing, routed] = defaults ?? [];
  if (
    !lines[0]?.startsWith('Logging: ') ||
    !incoming ||
    !outgoing ||
    !routed ||
    !lines[2]?.startsWith('New profiles: ')
  )
    return null;

  const [heading, separator, ...entries] = lines.slice(3).filter((line) => line.trim());
  if (
    heading !== undefined &&
    (!/^To +Action +From$/.test(heading) || !/^-+ +-+ +-+$/.test(separator ?? ''))
  )
    return null;

  const rules: UfwRule[] = [];
  for (const entry of entries) {
    // UFW prints comments after " # ". They can contain private text and do not affect matching.
    const line = (entry.split(' # ', 1)[0] ?? '').trim();
    const match = line.match(/^(.+?) +(ALLOW|DENY|REJECT|LIMIT) (IN|OUT|FWD) {2,}(.+)$/);
    if (!match || /[\x00-\x1f\x7f]/.test(line)) return null;
    const [, to, action, direction, from] = match;
    if (!to || !from) return null;
    rules.push({
      to,
      from: from.replace(/ +\((?:log|log-all)\)$/, ''),
      action: action as UfwRule['action'],
      direction: direction as UfwRule['direction'],
    });
  }
  return {
    state: 'active',
    defaults: { incoming, outgoing, routed },
    rules,
  };
}
