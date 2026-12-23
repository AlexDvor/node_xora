import {
  responses,
  object,
  array,
  string,
  count,
  number,
  boolean,
  timestamp,
  nullableString,
} from '../../common/schemas/monitoring.schema.js';
export const archiveSchema = {
  tags: ['Metrics'],
  summary: 'Read persisted one-minute aggregates',
  description:
    'One series (cpu, memory, swap, rx, tx, temperature:<id>). UTC minute boundaries [from,to), maximum seven days. Only closed minutes, up to 360 minutes per page. Continue with nextFrom and the same to. time is epoch milliseconds. Mean, minimum and maximum use valid samples only in %, B/s or °C. Missing minutes and changed streamId are gaps. An empty page is valid. Archive outages return 503.',
  querystring: object({
    series: {
      type: 'string',
      maxLength: 1024,
      pattern: '^(cpu|memory|swap|rx|tx|temperature:[^,\\s]+)$',
    },
    from: timestamp,
    to: timestamp,
  }),
  response: responses(
    object({
      series: string,
      from: timestamp,
      to: timestamp,
      nextFrom: nullableString,
      points: array(
        object({
          time: count,
          streamId: string,
          count,
          min: number,
          max: number,
          mean: number,
          partial: boolean,
        }),
      ),
    }),
  ),
};
