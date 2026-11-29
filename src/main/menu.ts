import { Menu, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { t } from '../shared/i18n';
import { EXTERNAL_LINKS } from '../shared/ipc';

export function installMenu(options: { devTools: boolean }): void {
  const view: MenuItemConstructorOptions[] = [
    { role: 'reload', label: t('main.menu.reload') },
    { type: 'separator' },
    { role: 'resetZoom', label: t('main.menu.resetZoom') },
    { role: 'zoomIn', label: t('main.menu.zoomIn') },
    { role: 'zoomOut', label: t('main.menu.zoomOut') },
    { type: 'separator' },
    { role: 'togglefullscreen', label: t('main.menu.fullscreen') },
  ];
  if (options.devTools) view.splice(1, 0, { role: 'toggleDevTools', label: t('main.menu.devTools') });

  const template: MenuItemConstructorOptions[] = [
    {
      label: process.platform === 'darwin' ? t('app.name') : t('main.menu.app'),
      submenu:
        process.platform === 'darwin'
          ? [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: t('main.menu.quit') },
            ]
          : [{ role: 'quit', label: t('main.menu.quit') }],
    },
    {
      label: t('main.menu.edit'),
      submenu: [
        { role: 'undo', label: t('main.menu.undo') },
        { role: 'redo', label: t('main.menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t('main.menu.cut') },
        { role: 'copy', label: t('main.menu.copy') },
        { role: 'paste', label: t('main.menu.paste') },
        { role: 'selectAll', label: t('main.menu.selectAll') },
      ],
    },
    { label: t('main.menu.view'), submenu: view },
    { label: t('main.menu.window'), submenu: [{ role: 'minimize', label: t('main.menu.minimize') }] },
    {
      label: t('main.menu.help'),
      submenu: [
        { label: t('main.menu.site'), click: () => void shell.openExternal(EXTERNAL_LINKS.site) },
        { label: t('main.menu.issues'), click: () => void shell.openExternal(EXTERNAL_LINKS.issues) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
