import { describe, expect, it } from 'vitest';
import { BoundedCache } from '../../src/core/perf/boundedCache';

describe('可重建数据缓存', () => {
  it('条目上限淘汰最久未使用项，读取空字符串也刷新顺序', () => {
    const cache = new BoundedCache<string>(2, 100);
    cache.set('a', '', 0);
    cache.set('b', 'b', 2);
    expect(cache.get('a')).toBe('');
    cache.set('c', 'c', 2);
    expect([...cache.keys()]).toEqual(['a', 'c']);
  });

  it('键名也占用预算，大项能一次挤掉多个旧项，超大项不污染缓存', () => {
    const cache = new BoundedCache<number>(8, 12);
    for (const key of ['a', 'b', 'c']) cache.set(key, 1, 2);
    cache.set('大', 2, 6);
    expect([...cache.keys()]).toEqual(['c', '大']);
    cache.set('超大', 3, 10);
    expect([...cache.keys()]).toEqual(['c', '大']);
    cache.set('大', 4, 12);
    expect(cache.get('大')).toBeUndefined();
    expect(cache.get('c')).toBe(1);
  });

  it('替换、失效和清空归还原有预算', () => {
    const cache = new BoundedCache<number>(8, 12);
    cache.set('a', 1, 10);
    cache.set('a', 2, 2);
    cache.set('b', 3, 6);
    expect(cache.get('a')).toBe(2);
    cache.delete('b');
    cache.set('c', 4, 6);
    expect(cache.get('a')).toBe(2);
    cache.clear();
    cache.set('d', 5, 10);
    expect([...cache.keys()]).toEqual(['d']);
  });
});
