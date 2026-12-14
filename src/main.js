// Registers the Wardrobe with NPC Book. Data: ext.wardrobe = { items: [{ id, name, slots, note }] } on NPC cards, on each
// chat's NPC copies and on personas. Cards and chats saved before this extension existed keep their wardrobe in NPC
// Book's old top-level `wardrobe` field; it is read from there until the wardrobe is saved here.

import { mountAssistGenerator, mountGenerator } from './generator.js';
import { SLOT_LABEL, api, clone, inferSlots, normalize, normalizeSlots, resolveOutfit, uniqueId, xt } from './host.js';
import { DEFAULT_GROWTH_RULE, mountSettings, settings } from './settings.js';
import { mountWardrobe } from './wardrobeEditor.js';

export const ID = 'wardrobe';
let refreshLibraryWardrobe = null;

/** A character's wardrobe items: this extension's data, else NPC Book's older top-level `wardrobe`. */
export function itemsOf(data, subject) {
    if (Array.isArray(data?.items)) return data.items;
    return Array.isArray(subject?.wardrobe) ? subject.wardrobe : [];
}

/** Add raw items ({name, slots?, note?} or names) that are not in `items` yet. Returns { items, added }. */
function addItems(items, raws) {
    const out = [...items];
    const added = [];
    for (const raw of Array.isArray(raws) ? raws : []) {
        const name = String(typeof raw === 'string' ? raw : raw?.name ?? '').trim();
        if (!name || /^(nothing|none|naked|nude)$/i.test(name) || out.some(i => normalize(i.name) === normalize(name))) continue;
        const slots = raw && typeof raw === 'object' && (raw.slots ?? raw.slot) ? normalizeSlots(raw.slots ?? raw.slot) : inferSlots(name);
        const item = { id: uniqueId(raw?.id || name, x => out.some(i => i.id === x)), name, slots, note: String(raw?.note ?? raw?.description ?? '').trim() };
        out.push(item);
        added.push(item);
    }
    return { items: out, added };
}

/** Add any worn outfit items from `subject` that are not yet in `items`. Returns { items, added }. */
function syncOutfitToItems(items, subject) {
    const worn = resolveOutfit(subject?.outfit, subject?.wardrobe || []);
    return addItems(items, worn.map(w => ({ id: w.id, name: w.name, slots: w.slots })));
}

/** Wardrobe tab / sheet: optional inline generator + editor on the draft `data`, filled from older data the first time. */
function renderSheet(host, data, legacySubject, who, note, { inlineGenerator = true, syncOutfit = null } = {}) {
    if (!Array.isArray(data.items)) data.items = clone(itemsOf(null, legacySubject));
    const head = `<div class="npcb-row" style="align-items:center;gap:8px;margin-bottom:4px">
        ${note ? `<small class="npcb-dim" style="flex:1">${note}</small>` : '<span style="flex:1"></span>'}
        ${syncOutfit ? '<div class="menu_button npcbw-sync-outfit" style="width:auto;margin:0;padding:3px 8px;font-size:.82em" title="Copy any items currently worn on the Outfit tab into this wardrobe"><i class="fa-solid fa-shirt"></i> + Add worn outfit</div>' : ''}
    </div>`;
    host.html(`${head}${inlineGenerator ? '<div class="npcbw-gen-host"></div>' : ''}<div class="npcbw-ed-host"></div>`);
    const ed = mountWardrobe(host.find('.npcbw-ed-host'), data, { key: legacySubject?.id || 'persona' });
    if (inlineGenerator) mountGenerator(host.find('.npcbw-gen-host'), data, who, () => ed.refresh());
    host.off('.npcbwsync');
    if (syncOutfit) {
        host.on('click.npcbwsync', '.npcbw-sync-outfit', () => {
            const added = syncOutfit();
            ed.refresh();
            if (added > 0) toastr.success(`Added ${added} worn outfit item${added === 1 ? '' : 's'} to wardrobe.`, 'NPC Book — Wardrobe');
            else toastr.info('All worn outfit items are already in the wardrobe (save the card to sync newly added draft items).', 'NPC Book — Wardrobe');
        });
    }
    return ed;
}

export async function register() {
    api.registerExtension({
        id: ID,
        label: 'Wardrobe',
        defaultData: () => ({}),
        sheetLabel: 'Wardrobe',
        cardTab: {
            label: 'Wardrobe',
            icon: 'fa-users-viewfinder',
            render(host, { data, template, isNew, id, scope }) {
                const isLibrary = scope === 'template';
                if (!Array.isArray(data.items)) data.items = clone(itemsOf(null, template));
                // On new cards created with an initial outfit (e.g. ST card import), populate the wardrobe immediately.
                if (isNew && Array.isArray(template?.outfit) && template.outfit.length) {
                    const r = syncOutfitToItems(data.items, template);
                    if (r.added.length) data.items = r.items;
                }
                const syncOutfit = () => {
                    const live = isLibrary ? (id ? api.getLibrary()?.[id] : null) : (id ? api.getChatScene()?.instances?.[id] : null);
                    let r = syncOutfitToItems(data.items, template);
                    if (live) r = syncOutfitToItems(r.items, live);
                    const count = r.items.length - data.items.length;
                    data.items = r.items;
                    return count;
                };
                const ed = renderSheet(host, data, template, () => template, scope === 'instance'
                    ? 'This chat\'s own wardrobe. Changes stay in this chat; the Library card is not touched.'
                    : 'The clothing this NPC owns. Each chat starts from this list; set what they wear on the Outfit tab.',
                    { inlineGenerator: !isLibrary, syncOutfit });
                if (isLibrary) refreshLibraryWardrobe = () => ed.refresh();
            },
            // Whenever a card (or chat instance) is saved, ensure every item in its outfit is also in its wardrobe.
            onSave({ id, scope, data }) {
                const card = scope === 'template' ? api.getLibrary()?.[id] : api.getChatScene()?.instances?.[id];
                if (!card) return;
                const have = itemsOf(data, card);
                const r = syncOutfitToItems(have, card);
                if (r.added.length) api.setExtData(id, ID, { ...(data || {}), items: r.items }, { scope });
            },
            renderAssist(panel, { data, template, isNew, id, readCard, close }) {
                if (!Array.isArray(data.items)) data.items = clone(itemsOf(null, template));
                const who = () => {
                    const live = typeof readCard === 'function' ? readCard() : null;
                    return live ? { ...(template || {}), ...live, traits: live.identity || template?.traits } : (template || {});
                };
                mountAssistGenerator(panel, data, who, () => refreshLibraryWardrobe?.(), { key: isNew ? '__new__' : (id || '__default__'), close });
            },
        },
        // Also a tab in a chat NPC's popover, next to State and Outfit (saved with that popover's Save).
        chatTab: { wide: true },
        personaSheet: {
            label: 'Wardrobe',
            icon: 'fa-users-viewfinder',
            render(host, { data, subject, name }) {
                renderSheet(host, data, subject, () => ({ name, description: SillyTavern.getContext().powerUserSettings?.persona_description || '' }),
                    'The clothing you own. Set what you wear at the start on the Starting outfit tab.');
            },
        },

        // The paperdoll and the AI pick from the wardrobe. Strict while "Only wear what is in the wardrobe" is on,
        // except that NPCs may put on new clothing from the story ("NPCs can get new clothing"), and greetings may name
        // anything (it joins the wardrobe, as before). Characters without a wardrobe are not limited.
        outfitCatalog({ source, kind, subject, ext }) {
            const s = settings();
            const items = itemsOf(ext?.[ID], subject);
            const strict = !!items.length && s.enforce && (source === 'editor' || (source === 'tracker' && !(kind === 'char' && s.allowGrowth)));
            return { items, strict, editLabel: 'Edit wardrobe', editIcon: 'fa-users-viewfinder' };
        },

        // A new NPC's entry lists its wardrobe and names items from it in "outfit": give those names the wardrobe's slots.
        transformEntry(entry, { source }) {
            if (source !== 'tracker' || !Array.isArray(entry.wardrobe) || !entry.outfit) return undefined;
            const listed = addItems([], entry.wardrobe).items;
            const fix = (x) => {
                if (typeof x !== 'string') return x;
                const it = listed.find(i => normalize(i.name) === normalize(x) || i.id === String(x).trim().toLowerCase());
                return it ? { name: it.name, slots: it.slots } : x;
            };
            const o = entry.outfit;
            if (Array.isArray(o)) return { ...entry, outfit: o.map(fix) };
            if (typeof o === 'string') return { ...entry, outfit: [fix(o)] };
            if (o && typeof o === 'object' && Array.isArray(o.wear)) return { ...entry, outfit: { ...o, wear: o.wear.map(fix) } };
            return undefined;
        },
        entryKeys: ['wardrobe'],

        // A new NPC: its listed wardrobe, plus anything it wears that the list forgot.
        fromTracker(entry, template) {
            let { items } = addItems([], entry.wardrobe);
            items = addItems(items, (template.outfit || []).map(w => ({ id: w.id, name: w.name, slots: w.slots }))).items;
            return items.length ? { items } : null;
        },

        // New clothing from the story joins this chat's wardrobe: worn items it does not own yet (and any "wardrobe" list).
        onTrackerEntry({ kind, source, entry, data, instance, user }) {
            const s = settings();
            if (kind === 'char') {
                if (source === 'tracker' && !s.allowGrowth) return undefined;
                const have = itemsOf(data, instance);
                const worn = resolveOutfit(instance.outfit, instance.wardrobe || []);
                const r = addItems(have, [...(source === 'tracker' && Array.isArray(entry.wardrobe) ? entry.wardrobe : []), ...worn.map(w => ({ id: w.id, name: w.name, slots: w.slots }))]);
                return r.added.length ? { ...(data || {}), items: r.items } : undefined;
            }
            if (kind === 'user' && source === 'greeting' && user) {
                const have = itemsOf(data, api.getSettings().personas?.[user.persona] || null);
                const r = addItems(have, (user.outfit || []).filter(w => w?.name).map(w => ({ id: w.id, name: w.name, slots: w.slots })));
                return r.added.length ? { ...(data || {}), items: r.items } : undefined;
            }
            return undefined;
        },

        // What the AI is told: the wardrobe of everyone in the scene (also for older data, hence sceneXmlAlways).
        sceneXmlAlways: true,
        sceneXml({ kind, data, instance, subject }) {
            if (!settings().includeWardrobe || !api.getSettings().trackOutfits) return '';
            const items = itemsOf(data, kind === 'user' ? subject : instance);
            if (!items.length) return '';
            return `<wardrobe>${xt(items.map(i => `${i.id} = ${i.name} [${(i.slots || []).map(k => SLOT_LABEL[k] || k).join(', ')}]${i.note ? ` (${i.note})` : ''}`).join('; '))}</wardrobe>`;
        },
        instructions() {
            const s = settings();
            if (!api.getSettings().trackOutfits) return '';
            if (!s.enforce) return 'Wardrobes:\n- A character\'s <wardrobe> lists the clothing they own; prefer it when they change.\n- A new character also gets "wardrobe": 4-8 items that fit their role, as [{"name": "...", "slots": ["..."]}].';
            return String(s.rules || '').replaceAll('[[GROWTH_RULE]]', s.allowGrowth ? DEFAULT_GROWTH_RULE : '');
        },
    });
    mountSettings(api);
}
