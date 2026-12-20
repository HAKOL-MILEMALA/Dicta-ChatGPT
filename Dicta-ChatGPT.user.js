// ==UserScript==
// @name         נקדן Dicta ל-ChatGPT
// @namespace    HAKOL-MILEMALA.DictaChatGPT
// @version      1.2.2
// @description  ניקוד באמצעות Dicta, שימור עיצוב המקור ורשימת תיקונים לפי ההקשר
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @homepageURL  https://github.com/HAKOL-MILEMALA/Dicta-ChatGPT
// @supportURL   https://github.com/HAKOL-MILEMALA/Dicta-ChatGPT/issues
// @downloadURL  https://raw.githubusercontent.com/HAKOL-MILEMALA/Dicta-ChatGPT/main/Dicta-ChatGPT.user.js
// @updateURL    https://raw.githubusercontent.com/HAKOL-MILEMALA/Dicta-ChatGPT/main/Dicta-ChatGPT.user.js
// @grant        GM_xmlhttpRequest
// @connect      nakdan-5-3.loadbalancer.dicta.org.il
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    // ==========================================
    // הגדרות Dicta
    // ==========================================

    const API_URL =
        'https://nakdan-5-3.loadbalancer.dicta.org.il/addnikud';

    // המפתח שבו השתמשנו בגרסה הקודמת.
    const API_KEY =
        'c2d29262-882b-41e3-be0f-2f2a8c644f00';

    const REQUEST_INTERVAL = 15000;

    const STORAGE_GENRE = 'dicta_chatgpt_genre_v1';
    const STORAGE_LAST_REQUEST = 'dicta_chatgpt_last_request_v1';
    const STORAGE_LOCK = 'dicta_chatgpt_request_lock_v1';

    const TAB_ID =
        'tab_' + Math.random().toString(36).slice(2);

    const GENRES = [
        'modern',
        'rabbinic',
        'premodern'
    ];

    const GENRE_LABELS = {
        modern: 'עברית מודרנית',
        rabbinic: 'לשון חז״ל / רבנית / ארמית',
        premodern: 'לשון קדם־מודרנית'
    };

    let requestInProgress = false;

    // ==========================================
    // כלי עזר
    // ==========================================

    function log(message, ...details) {
        console.log('[נקדן Dicta]', message, ...details);
    }

    function getStorage(key) {
        try {
            return localStorage.getItem(key);
        } catch (_) {
            return null;
        }
    }

    function setStorage(key, value) {
        try {
            localStorage.setItem(key, value);
            return true;
        } catch (_) {
            return false;
        }
    }

    function removeStorage(key) {
        try {
            localStorage.removeItem(key);
        } catch (_) {
            // אין צורך בפעולה נוספת.
        }
    }

    function normalizeText(text) {
        return String(text || '')
            .replace(/\r\n?/g, '\n')
            .replace(/\u00a0/g, ' ');
    }

    function stripOuterNewlines(text) {
        return normalizeText(text)
            .replace(/^\n+/, '')
            .replace(/\n+$/, '');
    }

    function isVisible(element) {
        if (!element) return false;

        const style = window.getComputedStyle(element);

        return (
            element.getClientRects().length > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden'
        );
    }

    // ==========================================
    // איתור תיבת ההודעה של ChatGPT
    // ==========================================

    function findComposer() {
        // בגרסאות החדשות של ChatGPT עורך ההודעות
        // הוא ProseMirror עם data-composer-markdown.
        // חשוב: החיפוש מתבצע בכל document ולא רק בתוך main.

        const selectors = [
            '[data-composer-markdown][contenteditable="true"]',
            '.ProseMirror[contenteditable="true"][role="textbox"]',
            '[data-composer-input-layout="multiline"] [contenteditable="true"][role="textbox"]',
            '#prompt-textarea',
            '[data-testid="prompt-textarea"]',
            'textarea'
        ];

        for (const selector of selectors) {
            const candidates = Array.from(
                document.querySelectorAll(selector)
            );

            const visibleCandidates = candidates.filter(element => {
                return (
                    isVisible(element) &&
                    !element.disabled &&
                    element.getAttribute('aria-disabled') !== 'true'
                );
            });

            if (!visibleCandidates.length) {
                continue;
            }

            // עדיפות לעורך המדויק שהצגת.
            const preferred = visibleCandidates.find(element =>
                element.hasAttribute('data-composer-markdown') &&
                element.classList.contains('ProseMirror')
            );

            if (preferred) {
                return preferred;
            }

            return visibleCandidates[0];
        }

        console.error(
            '[נקדן Dicta] לא נמצאה תיבת הודעה.',
            'עורכים שנמצאו:',
            Array.from(
                document.querySelectorAll(
                    '[contenteditable="true"], textarea'
                )
            )
        );

        return null;
    }

    // ==========================================
    // קריאת הטקסט מהעורך
    // ==========================================

    function readPlainComposer(element) {
        if (
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLInputElement
        ) {
            return element.value || '';
        }

        return element.innerText ||
            element.textContent ||
            '';
    }

    // ==========================================
    // המרת HTML ל-Markdown לצורך שמירת עיצוב
    // ==========================================

    function serializeListItem(item, depth, marker) {
        let content = '';

        for (const child of Array.from(item.childNodes)) {
            if (
                child.nodeType === Node.ELEMENT_NODE &&
                ['ul', 'ol'].includes(
                    child.tagName.toLowerCase()
                )
            ) {
                content += '\n' +
                    serializeList(child, depth + 1);
            } else {
                content += serializeNode(child);
            }
        }

        content = content.replace(/\n+$/, '');

        const indentation = '  '.repeat(depth);

        return indentation +
            marker +
            ' ' +
            content +
            '\n';
    }

    function serializeList(list, depth = 0) {
        const ordered =
            list.tagName.toLowerCase() === 'ol';

        const items = Array.from(list.children)
            .filter(child =>
                child.tagName.toLowerCase() === 'li'
            );

        return items.map((item, index) => {
            const marker = ordered
                ? `${index + 1}.`
                : '-';

            return serializeListItem(
                item,
                depth,
                marker
            );
        }).join('');
    }

    function serializeTable(table) {
        const rows = Array.from(
            table.querySelectorAll('tr')
        );

        if (!rows.length) return '';

        const cells = rows.map(row =>
            Array.from(row.children)
                .filter(cell =>
                    ['td', 'th'].includes(
                        cell.tagName.toLowerCase()
                    )
                )
                .map(cell =>
                    Array.from(cell.childNodes)
                        .map(child => serializeNode(child))
                        .join('')
                        .replace(/\n+/g, ' ')
                        .replace(/\|/g, '\\|')
                        .trim()
                )
        );

        const columnCount = Math.max(
            ...cells.map(row => row.length)
        );

        if (!columnCount) return '';

        const normalized = cells.map(row => {
            const result = [...row];

            while (result.length < columnCount) {
                result.push('');
            }

            return result;
        });

        const lines = [];

        lines.push(
            '| ' + normalized[0].join(' | ') + ' |'
        );

        lines.push(
            '| ' +
            Array(columnCount).fill('---').join(' | ') +
            ' |'
        );

        for (const row of normalized.slice(1)) {
            lines.push('| ' + row.join(' | ') + ' |');
        }

        return '\n' + lines.join('\n') + '\n\n';
    }

    function serializeNode(node) {
        if (!node) return '';

        if (node.nodeType === Node.TEXT_NODE) {
            return node.nodeValue || '';
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return '';
        }

        const tag = node.tagName.toLowerCase();

        const content = () =>
            Array.from(node.childNodes)
                .map(child => serializeNode(child))
                .join('');

        const inner = content();

        switch (tag) {
            case 'br':
                return '\n';

            case 'strong':
            case 'b':
                return inner ? `**${inner}**` : '';

            case 'em':
            case 'i':
                return inner ? `*${inner}*` : '';

            case 'u':
                return inner ? `<u>${inner}</u>` : '';

            case 's':
            case 'del':
            case 'strike':
                return inner ? `~~${inner}~~` : '';

            case 'code':
                return inner
                    ? '`' + inner.replace(/`/g, '\\`') + '`'
                    : '';

            case 'pre':
                return '\n```\n' +
                    node.textContent +
                    '\n```\n\n';

            case 'a': {
                const href = node.getAttribute('href') || '';

                if (/^https?:\/\//i.test(href)) {
                    return `[${inner}](${href})`;
                }

                return inner;
            }

            case 'h1':
            case 'h2':
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6': {
                const level = Number(tag.substring(1));

                return '\n' +
                    '#'.repeat(level) +
                    ' ' +
                    inner.replace(/\n+$/, '') +
                    '\n\n';
            }

            case 'blockquote': {
                const lines = inner
                    .replace(/\n+$/, '')
                    .split('\n');

                return '\n' +
                    lines.map(line => '> ' + line).join('\n') +
                    '\n\n';
            }

            case 'ul':
            case 'ol':
                return '\n' + serializeList(node) + '\n';

            case 'li':
                return inner;

            case 'table':
                return serializeTable(node);

            case 'p':
                return inner
                    ? inner.replace(/\n+$/, '') + '\n'
                    : '\n';

            case 'div':
            case 'section':
            case 'article':
                return inner
                    ? inner.replace(/\n+$/, '') + '\n'
                    : '\n';

            case 'span': {
                const style =
                    node.getAttribute('style') || '';

                let result = inner;

                if (
                    /font-weight\s*:\s*(bold|[6-9]00)/i.test(style)
                ) {
                    result = `**${result}**`;
                }

                if (
                    /font-style\s*:\s*italic/i.test(style)
                ) {
                    result = `*${result}*`;
                }

                if (
                    /text-decoration[^;]*underline/i.test(style)
                ) {
                    result = `<u>${result}</u>`;
                }

                return result;
            }

            default:
                return inner;
        }
    }

    function readFormattedComposer(element) {
        if (
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLInputElement
        ) {
            return element.value || '';
        }

        const markdown = Array.from(element.childNodes)
            .map(node => serializeNode(node))
            .join('');

        return stripOuterNewlines(markdown);
    }

    function getComposerSnapshot(element) {
        const plainText = readPlainComposer(element);
        const formattedText = readFormattedComposer(element);

        const formattingSelector = [
            'strong',
            'b',
            'em',
            'i',
            'u',
            's',
            'del',
            'a',
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
            'ul',
            'ol',
            'blockquote',
            'table',
            'pre',
            'code'
        ].join(',');

        const hasFormatting =
            element.matches &&
            element.matches('textarea')
                ? false
                : Boolean(element.querySelector(formattingSelector));

        return {
            plainText,
            formattedText: hasFormatting
                ? formattedText
                : plainText,
            hasFormatting
        };
    }

    // ==========================================
    // הכנסת הטקסט המעובד לעורך ProseMirror
    // ==========================================

    function dispatchInput(element, text) {
        try {
            element.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                inputType: 'insertText',
                data: text
            }));
        } catch (_) {
            element.dispatchEvent(
                new Event('input', { bubbles: true })
            );
        }

        element.dispatchEvent(
            new Event('change', { bubbles: true })
        );
    }

    function selectComposerContents(element) {
        element.focus();

        const selection = window.getSelection();
        const range = document.createRange();

        range.selectNodeContents(element);

        selection.removeAllRanges();
        selection.addRange(range);
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // שומר על פסקאות ועל ירידות שורה בתוך פסקאות.
    function textToComposerHtml(text) {
        const normalized = normalizeText(text);

        const blocks = normalized.split(/\n{2,}/);

        return blocks.map(block => {
            if (!block) {
                return '<p><br></p>';
            }

            const lines = block
                .split('\n')
                .map(line => escapeHtml(line));

            return '<p>' +
                lines.join('<br>') +
                '</p>';
        }).join('');
    }

    function textsMatch(actual, expected) {
        const a = normalizeText(actual)
            .replace(/\n+$/, '');

        const b = normalizeText(expected)
            .replace(/\n+$/, '');

        return a === b;
    }

    function setComposerText(element, text) {
        element.focus();

        // תיבת textarea רגילה.
        if (
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLInputElement
        ) {
            const prototype = Object.getPrototypeOf(element);

            const descriptor = Object.getOwnPropertyDescriptor(
                prototype,
                'value'
            );

            if (descriptor && descriptor.set) {
                descriptor.set.call(element, text);
            } else {
                element.value = text;
            }

            dispatchInput(element, text);

            return textsMatch(
                readPlainComposer(element),
                text
            );
        }

        // מסלול ראשון: הכנסת HTML עם שמירת מבנה הפסקאות.
        try {
            selectComposerContents(element);

            const html = textToComposerHtml(text);

            document.execCommand(
                'insertHTML',
                false,
                html
            );

            dispatchInput(element, text);

            if (
                textsMatch(
                    readPlainComposer(element),
                    text
                )
            ) {
                return true;
            }

        } catch (error) {
            log('הכנסת HTML לעורך נכשלה', error);
        }

        // מסלול שני: הכנסת טקסט רגיל.
        try {
            selectComposerContents(element);

            document.execCommand(
                'insertText',
                false,
                text
            );

            dispatchInput(element, text);

            if (
                textsMatch(
                    readPlainComposer(element),
                    text
                )
            ) {
                return true;
            }

        } catch (error) {
            log('הכנסת טקסט רגיל לעורך נכשלה', error);
        }

        // לא משנים ישירות את ה-DOM של ProseMirror,
        // כדי לא לפגוע במצב הפנימי של העורך.
        return false;
    }

    // ==========================================
    // סוג הלשון
    // ==========================================

    function getCurrentGenre() {
        const value =
            getStorage(STORAGE_GENRE) || 'modern';

        return GENRES.includes(value)
            ? value
            : 'modern';
    }

    // ==========================================
    // מניעת בקשות מקבילות
    // ==========================================

    function acquireRequestSlot() {
        const now = Date.now();

        const last = Number(
            getStorage(STORAGE_LAST_REQUEST) || 0
        );

        const elapsed = now - last;

        if (last && elapsed < REQUEST_INTERVAL) {
            const seconds = Math.ceil(
                (REQUEST_INTERVAL - elapsed) / 1000
            );

            return {
                success: false,
                message:
                    `יש להמתין עוד ${seconds} שניות לפני בקשה נוספת.`
            };
        }

        try {
            const lock = JSON.parse(
                getStorage(STORAGE_LOCK) || 'null'
            );

            if (
                lock &&
                lock.expires > now &&
                lock.owner !== TAB_ID
            ) {
                return {
                    success: false,
                    message:
                        'בקשת Dicta אחרת עדיין מתבצעת בלשונית אחרת.'
                };
            }

        } catch (_) {
            // נעילה פגומה תוחלף.
        }

        setStorage(
            STORAGE_LOCK,
            JSON.stringify({
                owner: TAB_ID,
                expires: now + 120000
            })
        );

        setStorage(
            STORAGE_LAST_REQUEST,
            String(now)
        );

        return { success: true };
    }

    function releaseRequestSlot() {
        try {
            const lock = JSON.parse(
                getStorage(STORAGE_LOCK) || 'null'
            );

            if (lock && lock.owner === TAB_ID) {
                removeStorage(STORAGE_LOCK);
            }

        } catch (_) {
            removeStorage(STORAGE_LOCK);
        }
    }

    // ==========================================
    // פענוח תשובת Dicta
    // ==========================================

    function findArray(value) {
        if (Array.isArray(value)) {
            return value;
        }

        if (!value || typeof value !== 'object') {
            return null;
        }

        if (Array.isArray(value.list)) {
            return value.list;
        }

        if (Array.isArray(value.array)) {
            return value.array;
        }

        if (Array.isArray(value.tokens)) {
            return value.tokens;
        }

        return null;
    }

    function extractTokens(response) {
        const data = response && response.data
            ? response.data
            : response;

        return (
            findArray(data) ||
            findArray(data && data.list) ||
            findArray(data && data.array)
        );
    }

    function vocalizeTokens(tokens) {
        return tokens.map(token => {
            if (!token || typeof token !== 'object') {
                return '';
            }

            const original = String(
                token.str ?? token.pStr ?? ''
            );

            const nakdan = token.nakdan || {};

            const options =
                findArray(nakdan.options) ||
                findArray(nakdan.list) ||
                findArray(nakdan.array) ||
                findArray(token.options) ||
                [];

            // האפשרות הראשונה היא האפשרות המועדפת של Dicta.
            const preferred = options[0];

            if (
                preferred &&
                typeof preferred.w === 'string'
            ) {
                // Dicta מפריד תחיליות באמצעות |.
                return preferred.w.replace(/\|/g, '');
            }

            // סימני פיסוק ומפרידים נשמרים מהמקור.
            return original;

        }).join('');
    }

    // ==========================================
    // בניית הנחיות לבדיקת ההקשר
    // ==========================================

    function buildReviewPrompt(
        originalPlain,
        originalFormatted,
        vocalized,
        hasFormatting
    ) {
        const instructions = [
            'השתמש בתוצאת הניקוד של Dicta כבסיס, ובדוק אותה באופן מקצועי לפי ההקשר.',
            '',
            'הנחיות מחייבות לגבי הטקסט:',
            '1. החזר את אותו הטקסט בדיוק, עם תיקוני ניקוד בלבד.',
            '2. אין לשנות מילים, אותיות, ניסוחים או סדר מילים.',
            '3. יש לשמר את הפסקאות, ירידות השורה, הרווחים, הכותרות וסימני הפיסוק.',
            '4. יש לבדוק מילים דו-משמעיות לפי משמעות המשפט וההקשר הרחב.',
            '5. יש לתת עדיפות להבנת המשמעות ולא לבחור אוטומטית באפשרות הראשונה של Dicta.',
            '6. אם יש שגיאת כתיב או ניסוח קריטית, אין לתקן אותה בתוך הטקסט. אפשר להעיר עליה בנפרד.',
            '7. אין להציג ניחוש כניקוד ודאי. במקרה של ספק אמיתי, ציין זאת בהערה נפרדת.',
            '',
            'הנחיות לגבי העיצוב:',
            '8. המקור המעוצב מיוצג בהמשך באמצעות Markdown.',
            '9. יש לשחזר את העיצוב המקורי בתוצאה: כותרות, פסקאות, הדגשות, כתב נטוי, רשימות, ציטוטים, קישורים וטבלאות, ככל שהם קיימים במקור.',
            '10. אין להוסיף עיצוב שלא היה במקור.',
            '11. אם המקור היה טקסט פשוט, יש להשאיר אותו פשוט.',
            '',
            'הנחיות לגבי רשימת התיקונים:',
            '12. לאחר הטקסט המלא והמנוקד, הוסף כותרת: "תיקוני ניקוד שבוצעו לפי ההקשר".',
            '13. הצג רק מילים שבהן שינית את הצעת Dicta בעקבות בדיקת ההקשר.',
            '14. בכל תיקון הצג: הצעת Dicta ← הניקוד הסופי, ולאחר מכן הסבר קצר מדוע ההקשר מחייב את התיקון.',
            '15. אין לכלול ברשימה מילים שלא שינית.',
            '16. אם לא ביצעת תיקונים ביחס ל-Dicta, כתוב: "לא נדרשו תיקוני ניקוד מעבר להצעת Dicta."',
            '17. אין להציג תיקון כתיב או ניסוח כחלק מרשימת תיקוני הניקוד.',
            '',
            'סדר התשובה:',
            'א. תחילה הטקסט כולו, מנוקד ומעוצב, ללא הקדמה.',
            'ב. אחריו רשימת תיקוני הניקוד לפי ההקשר.',
            'ג. בסוף, רק אם יש צורך, הערות נפרדות על שגיאות כתיב או על ספק אמיתי בניקוד.'
        ];

        return [
            instructions.join('\n'),
            '',
            '===== הטקסט המקורי כפי שנשלח ל-Dicta =====',
            originalPlain,
            '',
            '===== הטקסט המקורי עם העיצוב =====',
            hasFormatting
                ? originalFormatted
                : 'המקור אינו מכיל עיצוב מיוחד שזוהה; יש לשמר את מבנה הטקסט והפסקאות.',
            '',
            '===== תוצאת הניקוד של Dicta =====',
            vocalized,
            '',
            '===== סוף הבקשה ====='
        ].join('\n');
    }

    // ==========================================
    // שליחת בקשת הניקוד ל-Dicta
    // ==========================================

    function sendToDicta(text, genre) {
        return new Promise((resolve, reject) => {
            const payload = {
                task: 'nakdan',
                useTokenization: true,
                genre,
                data: text,
                addmorph: false,
                matchpartial: true,
                keepmetagim: false,
                keepqq: true,
                apiKey: API_KEY
            };

            GM_xmlhttpRequest({
                method: 'POST',
                url: API_URL,

                headers: {
                    'Content-Type':
                        'text/plain;charset=UTF-8',
                    'Accept': 'application/json'
                },

                data: JSON.stringify(payload),
                timeout: 120000,

                onload(response) {
                    if (
                        response.status < 200 ||
                        response.status >= 300
                    ) {
                        reject(new Error(
                            `שרת Dicta החזיר שגיאת HTTP ${response.status}.`
                        ));
                        return;
                    }

                    let parsed;

                    try {
                        parsed = JSON.parse(
                            response.responseText
                        );
                    } catch (_) {
                        reject(new Error(
                            'Dicta החזיר תשובה שאינה JSON תקין.'
                        ));
                        return;
                    }

                    const tokens = extractTokens(parsed);

                    if (!tokens || !tokens.length) {
                        reject(new Error(
                            'התקבלה תשובה מ-Dicta, אבל לא נמצאו בה מילות ניקוד.'
                        ));
                        return;
                    }

                    const result = vocalizeTokens(tokens);

                    if (!result) {
                        reject(new Error(
                            'לא התקבל טקסט מנוקד בתשובת Dicta.'
                        ));
                        return;
                    }

                    resolve(result);
                },

                onerror() {
                    reject(new Error(
                        'לא ניתן ליצור קשר עם שרת Dicta. בדוק חיבור לאינטרנט והרשאות Tampermonkey.'
                    ));
                },

                ontimeout() {
                    reject(new Error(
                        'הבקשה ל-Dicta חרגה מזמן ההמתנה.'
                    ));
                }
            });
        });
    }

    // ==========================================
    // עדכון פריט התפריט
    // ==========================================

    function setMenuItemStatus(
        item,
        titleText,
        descriptionText,
        type = 'normal'
    ) {
        if (!item) return;

        const title = item.querySelector(
            '[data-dicta-title]'
        );

        const description = item.querySelector(
            '[data-dicta-description]'
        );

        if (title) {
            title.textContent = titleText;
        }

        if (description) {
            description.textContent = descriptionText;
        }

        item.dataset.dictaState = type;
        item.title = descriptionText;
    }

    // ==========================================
    // תהליך הניקוד המלא
    // ==========================================

    async function runNakdan(menuItem, genre) {
        if (requestInProgress) return;

        const composer = findComposer();

        if (!composer) {
            setMenuItemStatus(
                menuItem,
                'נקד ובדוק',
                'לא מצאתי את תיבת ההודעה. אפשר לרענן את ChatGPT ולנסות שוב.',
                'error'
            );
            return;
        }

        // שומרים את הטקסט ואת העיצוב המקורי.
        const snapshot = getComposerSnapshot(composer);

        const originalPlain = snapshot.plainText;
        const originalFormatted = snapshot.formattedText;
        const hasFormatting = snapshot.hasFormatting;

        if (!originalPlain.trim()) {
            setMenuItemStatus(
                menuItem,
                'נקד ובדוק',
                'קודם הדבק טקסט בתיבת ההודעה.',
                'error'
            );
            return;
        }

        if (originalPlain.length > 30000) {
            setMenuItemStatus(
                menuItem,
                'נקד ובדוק',
                'הטקסט ארוך מדי. המגבלה היא 30,000 תווים.',
                'error'
            );
            return;
        }

        const slot = acquireRequestSlot();

        if (!slot.success) {
            setMenuItemStatus(
                menuItem,
                'נקד ובדוק',
                slot.message,
                'error'
            );
            return;
        }

        requestInProgress = true;
        menuItem.disabled = true;

        setMenuItemStatus(
            menuItem,
            'מנקד...',
            'הטקסט נשלח ל-Dicta. נא להמתין.',
            'working'
        );

        log('נשלחה בקשת ניקוד', {
            characters: originalPlain.length,
            genre,
            hasFormatting
        });

        try {
            const vocalized = await sendToDicta(
                originalPlain,
                genre
            );

            const prompt = buildReviewPrompt(
                originalPlain,
                originalFormatted,
                vocalized,
                hasFormatting
            );

            // מאתרים מחדש את העורך, כי הממשק יכול להשתנות
            // בזמן שבקשת Dicta מתבצעת.
            const currentComposer = findComposer();

            if (!currentComposer) {
                throw new Error(
                    'הניקוד התקבל, אבל לא הצלחתי למצוא מחדש את תיבת ההודעה.'
                );
            }

            const inserted = setComposerText(
                currentComposer,
                prompt
            );

            if (!inserted) {
                throw new Error(
                    'Dicta סיים לנקד, אבל הכנסת התוצאה לעורך נכשלה. הטקסט המקורי לא נמחק בכוונה.'
                );
            }

            setMenuItemStatus(
                menuItem,
                'הניקוד מוכן',
                'התוצאה הוכנסה לתיבה. שלח את ההודעה לבדיקה.',
                'success'
            );

            log('הניקוד התקבל והועבר לתיבת ההודעה', {
                originalLength: originalPlain.length,
                vocalizedLength: vocalized.length,
                formattingPreserved: hasFormatting
            });

        } catch (error) {
            console.error('[נקדן Dicta] שגיאה:', error);

            setMenuItemStatus(
                menuItem,
                'נקד ובדוק',
                error.message || 'אירעה שגיאה לא ידועה.',
                'error'
            );

        } finally {
            requestInProgress = false;
            releaseRequestSlot();

            if (menuItem.isConnected) {
                menuItem.disabled = false;
            }
        }
    }

    // ==========================================
    // יצירת אייקון לפריט בתפריט
    // ==========================================

    function makeIcon() {
        const wrapper = document.createElement('span');

        wrapper.setAttribute(
            'data-leading-icon-slot',
            'menu'
        );

        wrapper.className =
            'inline-flex flex-none items-center justify-center size-(--icon-leading-size)';

        const mark = document.createElement('span');

        mark.textContent = 'א׳';

        mark.style.cssText = [
            'display:inline-flex',
            'align-items:center',
            'justify-content:center',
            'width:20px',
            'height:20px',
            'border-radius:6px',
            'font-size:13px',
            'font-weight:700',
            'color:var(--text-primary,currentColor)',
            'background:var(--background-secondary,rgba(127,127,127,.13))'
        ].join(';');

        wrapper.appendChild(mark);

        return wrapper;
    }

    // ==========================================
    // יצירת פריט בתפריט הפלוס
    // ==========================================

    function createMenuItem(
        sourceButton,
        role,
        titleText,
        descriptionText
    ) {
        const item = sourceButton.cloneNode(false);

        item.removeAttribute('aria-current');
        item.removeAttribute('aria-selected');
        item.removeAttribute('tabindex');
        item.removeAttribute('data-plugin-impression-id');

        item.classList.remove(
            'bg-secondary-ghost-hover',
            'opacity-100'
        );

        item.classList.add('menu-row-opacity');

        item.dataset.dictaMenuItem = 'true';
        item.dataset.dictaMenuRole = role;
        item.type = 'button';

        const row = document.createElement('div');

        row.setAttribute(
            'data-menu-row-content',
            'true'
        );

        row.className =
            'flex w-full min-w-0 items-center gap-[var(--spacing-menu-item-content,calc(var(--spacing)*1.5))]';

        row.appendChild(makeIcon());

        const textWrap = document.createElement('span');
        textWrap.className = 'flex-1 min-w-0 truncate';

        const textLine = document.createElement('span');
        textLine.className =
            'flex min-w-0 items-center gap-menu-row-content';

        const title = document.createElement('span');
        title.className = 'min-w-0 truncate shrink-0';
        title.textContent = titleText;
        title.dataset.dictaTitle = 'true';

        const description = document.createElement('span');
        description.className =
            'min-w-0 flex-1 truncate text-sm text-codex-description';

        description.textContent = descriptionText;
        description.dataset.dictaDescription = 'true';

        textLine.append(title, description);
        textWrap.appendChild(textLine);

        row.appendChild(textWrap);
        item.appendChild(row);

        item.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();

            if (
                typeof event.stopImmediatePropagation === 'function'
            ) {
                event.stopImmediatePropagation();
            }

            // החלפת סוג הלשון.
            if (role === 'genre') {
                const current = getCurrentGenre();

                const nextIndex =
                    (GENRES.indexOf(current) + 1) % GENRES.length;

                const nextGenre = GENRES[nextIndex];

                setStorage(
                    STORAGE_GENRE,
                    nextGenre
                );

                updateGenreLabels(
                    item.closest(
                        '[data-composer-overlay-floating-ui="true"]'
                    )
                );

                log(
                    'סוג הלשון הוחלף',
                    GENRE_LABELS[nextGenre]
                );

                return;
            }

            // הפעלת הניקוד.
            runNakdan(item, getCurrentGenre());
        });

        return item;
    }

    function updateGenreLabels(overlay) {
        if (!overlay) return;

        const genre = getCurrentGenre();

        const runDescription = overlay.querySelector(
            '[data-dicta-menu-role="run"] [data-dicta-description]'
        );

        const genreDescription = overlay.querySelector(
            '[data-dicta-menu-role="genre"] [data-dicta-description]'
        );

        if (runDescription) {
            runDescription.textContent =
                `ניקוד · ${GENRE_LABELS[genre]}`;
        }

        if (genreDescription) {
            genreDescription.textContent =
                `${GENRE_LABELS[genre]} · לחץ להחלפה`;
        }
    }

    // ==========================================
    // הוספת הפעולות לתפריט הפלוס
    // ==========================================

    function injectMenuItem() {
        const overlays = document.querySelectorAll(
            '[data-composer-overlay-floating-ui="true"]'
        );

        overlays.forEach(overlay => {
            const primarySection = overlay.querySelector(
                '[data-mention-section-id="chatgpt-primary"]'
            );

            const items = primarySection &&
                primarySection.querySelector(
                    '[data-mention-section-items="true"]'
                );

            if (!items) return;

            // מניעת הוספה כפולה.
            if (
                items.querySelector(
                    '[data-dicta-menu-item="true"]'
                )
            ) {
                return;
            }

            const sourceButtons = items.querySelectorAll(
                'button[data-list-navigation-item="true"]'
            );

            if (!sourceButtons.length) return;

            const source =
                sourceButtons[1] || sourceButtons[0];

            const genre = getCurrentGenre();

            const runItem = createMenuItem(
                source,
                'run',
                'נקד ובדוק',
                `ניקוד · ${GENRE_LABELS[genre]}`
            );

            const genreItem = createMenuItem(
                source,
                'genre',
                'סוג הלשון',
                `${GENRE_LABELS[genre]} · לחץ להחלפה`
            );

            items.append(runItem, genreItem);
        });
    }

    // ==========================================
    // הפעלה
    // ==========================================

    function start() {
        injectMenuItem();

        const observer = new MutationObserver(() => {
            injectMenuItem();
        });

        observer.observe(
            document.body || document.documentElement,
            {
                childList: true,
                subtree: true
            }
        );

        log(
            'נקדן Dicta גרסה 1.2.1 נטען. הכפתור נמצא בתפריט הפלוס.'
        );
    }

    if (!getStorage(STORAGE_GENRE)) {
        setStorage(STORAGE_GENRE, 'modern');
    }

    if (document.readyState === 'loading') {
        document.addEventListener(
            'DOMContentLoaded',
            start,
            { once: true }
        );
    } else {
        start();
    }

})();
