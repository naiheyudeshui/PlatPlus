import {renderThemePanel} from '/platform/web/systemTools/themePanel.mjs';

export function mount(container, {appearance}) {
  if (!appearance) throw new Error('外观工具尚未获得宿主授权');
  const panel = renderThemePanel(container, appearance);
  return {dispose: () => panel.dispose()};
}
