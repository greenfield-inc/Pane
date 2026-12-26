import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EnterHint } from './InterceptorDropdown';

const shown = (pastes: boolean) => [...renderToStaticMarkup(<EnterHint pastes={pastes} />).matchAll(/<span class="([^"]*)">([^<]+)<\/span>/g)]
  .filter(([, classes]) => !classes.split(' ').includes('invisible')).map(([, , label]) => label);

it('says that Enter pastes only once a terminal is chosen', () => {
  expect(shown(false)).toEqual(['send as typed']);
  expect(shown(true)).toEqual(['paste']);
});
