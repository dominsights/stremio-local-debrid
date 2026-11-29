import { locales, translation, languageCode, direction, downloadText } from './i18n.mjs';

export const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const repository = 'https://github.com/origami-ltd/stremio-local-debrid';
const header = (config, language, title) => {
  const t = translation(language);
  const base = `${config.baseUrl}/${config.token}`;
  return `<!doctype html><html lang="${languageCode(language)}" dir="${direction(language)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><link rel="icon" href="${base}/assets/logo.png"><link rel="stylesheet" href="${base}/assets/style.css"><header><h1>${escapeHtml(title)}</h1><form><label for="lang">${t.language}</label><select id="lang" name="lang">${Object.entries(locales).map(([code, data]) => `<option value="${code}"${code === languageCode(language) ? ' selected' : ''}>${escapeHtml(data.localeName)}</option>`).join('')}</select><button aria-label="${t.language}">→</button></form></header>`;
};
const footer = language => `<footer><a href="${repository}">Origami · Stremio Local Debrid</a> · <a href="${repository}/blob/main/LICENSE.md">MIT-PoU</a> · <a href="${repository}/issues">GitHub</a></footer></html>`;

export function renderDashboard(config, language, downloads, sources, bytes, notice = '') {
  const t = translation(language);
  const base = `${config.baseUrl}/${config.token}/${languageCode(language)}`;
  const addonURL = `${base}/manifest.json`;
  const controls = downloadText(language);
  const rows = downloads.map((download, index) => {
    const status = download.status === 'complete' ? t.cached
      : download.status === 'stopped' ? controls.stopped
      : download.status === 'error' ? t.errors[download.error] || download.error
      : t.downloading;
    const filenameId = `download-file-${index}`;
    return `<tr role="row"><td role="cell" id="${filenameId}"><bdi>${escapeHtml(download.filename)}</bdi></td><td role="cell"${download.status === 'error' ? ' class="download-error"' : ''}><span class="download-label" aria-hidden="true">${t.status}</span><span>${escapeHtml(status)}</span></td><td role="cell"><span class="download-label" aria-hidden="true">${t.progress}</span><span>${(download.progress * 100).toFixed(1)}%</span></td><td role="cell"><span class="download-label" aria-hidden="true">${controls.actions}</span><a href="${base}/downloads/${download.infoHash}/stop" aria-describedby="${filenameId}">${controls.manage}</a></td></tr>`;
  }).join('');
  return `${header(config, language, t.name)}<p>${escapeHtml(t.description)}</p><p><a class="button" href="${escapeHtml(addonURL.replace(/^https?:/, 'stremio:'))}">${t.install}</a> · <a href="${base}/guide">${t.documentation}</a></p><label for="addon">${t.addonUrl}</label><input id="addon" readonly value="${escapeHtml(addonURL)}"><p class="muted">${(bytes / 2 ** 30).toFixed(1)} / ${(config.maxCacheBytes / 2 ** 30).toFixed(0)} GiB</p><p role="status">${escapeHtml(notice)}</p><table class="downloads" role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">${t.file}</th><th scope="col" role="columnheader">${t.status}</th><th scope="col" role="columnheader">${t.progress}</th><th scope="col" role="columnheader">${controls.actions}</th></tr></thead><tbody role="rowgroup">${rows}</tbody></table>${downloads.length ? '' : `<p class="muted">${t.empty}</p>`}<h2>${t.sources}</h2><ul>${sources.sources.map(source => `<li>${escapeHtml(source.name)}</li>`).join('')}</ul>${footer(language)}`;
}

export function renderGuide(config, language) {
  const t = translation(language);
  return `${header(config, language, t.documentation)}<p><a href="${config.baseUrl}/${config.token}/${languageCode(language)}/">${t.name}</a></p>${Object.entries(t.guide).map(([key, section]) => `<section><h2>${escapeHtml(section.title)}</h2><p>${escapeHtml(section.body)}</p>${key === 'setup' ? '<pre><code>git clone https://github.com/origami-ltd/stremio-local-debrid.git\ncd stremio-local-debrid\nnpm ci\nnpm run setup</code></pre><pre><code>npm run setup -- --no-service\nnpm start</code></pre>' : ''}</section>`).join('')}${footer(language)}`;
}

export function renderDownloadControl(config, language, downloads, csrf) {
  const text = downloadText(language);
  const base = `${config.baseUrl}/${config.token}/${languageCode(language)}`;
  const action = `${base}/downloads/${downloads[0].infoHash}/stop`;
  return `${header(config, language, text.title)}<p>${escapeHtml(text.explanation)}</p><ul>${downloads.map(download => `<li>${escapeHtml(download.filename)}</li>`).join('')}</ul><p>${escapeHtml(text.warning)}</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button name="mode" value="keep">${escapeHtml(text.keep)}</button><button name="mode" value="delete">${escapeHtml(text.remove)}</button><a href="${base}/">${escapeHtml(text.cancel)}</a></form>${footer(language)}`;
}
