import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FileNameLabel } from '../../src/components/FileNameLabel';

describe('文件树和标签栏文件名', () => {
  it('仅主名参与收缩，完整名称仍可读取', () => {
    const host = document.createElement('div');
    const name = '工作计划.审阅版.2026.bitable';
    host.innerHTML = renderToStaticMarkup(<FileNameLabel name={name} />);
    const label = host.firstElementChild!;
    expect(label.textContent).toBe(name);
    expect((label.firstElementChild as HTMLElement).style.textOverflow).toBe('ellipsis');
    expect(label.lastElementChild?.textContent).toBe('.bitable');
    expect((label.lastElementChild as HTMLElement).style.flexShrink).toBe('0');
  });

  it.each(['.gitignore', 'README', '结尾.', '目录.版本'])('不拆分 %s', (name) => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(<FileNameLabel name={name} isDir={name === '目录.版本'} />);
    expect(host.firstElementChild?.childElementCount).toBe(0);
    expect(host.textContent).toBe(name);
  });
});
