// Display-only icons ported from qigong-line-bot/schema.sql and migrations/005,008.
// Platform seasonal codes omit _27; platform complete-set codes include _7.
// Do not use icons to determine eligibility or award status.
export const fallbackBadgeIcon = '🏅';

export const curatedActivityBadgeIcons = Object.freeze([
  '🏅',
  '🌟',
  '🔥',
  '🐢',
  '☀️',
  '❄️',
  '🪷',
  '🌿',
  '🕊️',
  '💎',
  '🏆',
  '👑',
  '🌅',
  '🌙',
  '🎉',
  '🏮',
  '💫',
  '🌈',
  '🪨',
  '🍃'
] as const);

export const resolveBadgeIcon = (code: string, customIcon?: string | null): string => {
  if (typeof customIcon === 'string') {
    const trimmed = customIcon.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return Object.hasOwn(badgeIcons, code)
    ? badgeIcons[code]!
    : Object.hasOwn(venueBadgeIcons, code)
      ? venueBadgeIcons[code]!
      : fallbackBadgeIcon;
};

export const venueBadgeIcons: Readonly<Record<string, string>> = Object.freeze({
  venue_first_step: '🚩',
  venue_total_5: '🥉',
  venue_total_10: '🥈',
  venue_total_25: '🥇',
  venue_total_50: '🏆',
  venue_total_100: '👑'
});

export const allBadgeIcons: Readonly<Record<string, string>> = Object.freeze({
  ...venueBadgeIcons
});

export const badgeIcons: Readonly<Record<string, string>> = Object.freeze({
  streak_3: '🥉',
  streak_7: '🥈',
  streak_21: '🥇',
  streak_100: '💎',
  total_10: '🌱',
  total_100: '🌳',
  time_morning: '🌅',
  time_night: '🦉',
  seasonal_summer: '☀️',
  seasonal_winter: '❄️',
  combo_dayan_7: '🦢',
  combo_wuqinxi_7: '🐅',
  combo_huichun_7: '🌱',
  combo_guishou_7: '🐢',
  combo_zhengyang_7: '☀️',
  combo_jinggong_7: '🧘',
  method_dayan_7: '🪶',
  method_dayan_30: '🪽',
  method_dayan_100: '🌤️',
  method_wuqinxi_7: '🕊️',
  method_wuqinxi_30: '🐾',
  method_wuqinxi_100: '🦚',
  method_huichun_7: '🌱',
  method_huichun_30: '🍃',
  method_huichun_100: '🌿',
  method_guishou_7: '🐢',
  method_guishou_30: '🪷',
  method_guishou_100: '🏞️',
  method_zhengyang_7: '🌅',
  method_zhengyang_30: '☀️',
  method_zhengyang_100: '🌞',
  method_huanghai_7: '🌊',
  method_huanghai_30: '🌌',
  method_huanghai_100: '🌐',
  method_lotus_7: '🪷',
  method_lotus_30: '💮',
  method_lotus_100: '🌺',
  method_heqi_7: '🍀',
  method_heqi_30: '🌫️',
  method_heqi_100: '🌈',
  method_sanwo_7: '🌀',
  method_sanwo_30: '🫧',
  method_sanwo_100: '🪨',
  method_liuyin_7: '🎵',
  method_liuyin_30: '🎶',
  method_liuyin_100: '🔔',
  method_jinggong_7: '🧘',
  method_jinggong_30: '🪷',
  method_jinggong_100: '🌌'
});
