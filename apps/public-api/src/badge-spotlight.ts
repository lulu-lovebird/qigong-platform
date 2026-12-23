import type { LearnerLocale } from './learner-locale.js';

export const milestoneDays = [3, 7, 10, 14, 21, 30, 60, 90, 100, 180, 365] as const;

export interface MilestoneHint {
  readonly kind: 'streak' | 'total';
  readonly target: number;
  readonly remaining: number;
  readonly text: string;
}

const nextTarget = (value: number): number | null => {
  for (const target of milestoneDays) {
    if (value < target) return target;
  }
  return null;
};

export const nextMilestoneHint = (
  currentStreak: number,
  totalDays: number,
  locale: LearnerLocale
): MilestoneHint | null => {
  const streakTarget = currentStreak > 0 ? nextTarget(currentStreak) : null;
  const totalTarget = totalDays > 0 ? nextTarget(totalDays) : null;
  const streakGap = streakTarget === null ? Number.POSITIVE_INFINITY : streakTarget - currentStreak;
  const totalGap = totalTarget === null ? Number.POSITIVE_INFINITY : totalTarget - totalDays;

  if (!Number.isFinite(streakGap) && !Number.isFinite(totalGap)) return null;

  const useStreak = streakGap <= totalGap && streakTarget !== null;
  const kind: 'streak' | 'total' = useStreak ? 'streak' : 'total';
  const target = useStreak ? streakTarget : totalTarget!;
  const remaining = useStreak ? streakGap : totalGap;

  const text =
    locale === 'en'
      ? kind === 'streak'
        ? `🎯 ${remaining} more ${remaining === 1 ? 'day' : 'days'} to reach a ${target}-day streak!`
        : `🎯 ${remaining} more ${remaining === 1 ? 'day' : 'days'} to reach ${target} total practice days!`
      : locale === 'zh_CN'
        ? kind === 'streak'
          ? `🎯 距离连续打卡 ${target} 天还差 ${remaining} 天，加油！`
          : `🎯 距离累积打卡 ${target} 天还差 ${remaining} 天，继续保持！`
        : kind === 'streak'
          ? `🎯 距離連續打卡 ${target} 天還差 ${remaining} 天，加油！`
          : `🎯 距離累積打卡 ${target} 天還差 ${remaining} 天，繼續保持！`;

  return { kind, target, remaining, text };
};

export interface BadgeSpotlightEntry {
  readonly code: string;
  readonly zhTw: { readonly title: string; readonly howTo: string; readonly tip: string };
  readonly zhCn: { readonly title: string; readonly howTo: string; readonly tip: string };
  readonly en: { readonly title: string; readonly howTo: string; readonly tip: string };
}

export const badgeSpotlights: readonly BadgeSpotlightEntry[] = [
  {
    code: 'combo_dayan_7',
    zhTw: {
      title: '大雁雙修',
      howTo: '同一天完成「大雁初」與「大雁高」即可解鎖。',
      tip: '雙功法搭配，讓氣血更流暢、經絡更舒展。'
    },
    zhCn: {
      title: '大雁双修',
      howTo: '同一天完成「大雁初」与「大雁高」即可解锁。',
      tip: '双功法搭配，让气血更流畅、经络更舒展。'
    },
    en: {
      title: 'Dayan Double Practice',
      howTo: 'Complete both Dayan Beginner and Dayan Advanced on the same day.',
      tip: 'Pairing both sets keeps your energy flowing smoothly.'
    }
  },
  {
    code: 'combo_huichun_7',
    zhTw: {
      title: '回春功全套',
      howTo: '同一天完成「回春初」與「回春中」即可解鎖。',
      tip: '想找回活力感？本週試試一次把回春全套打完。'
    },
    zhCn: {
      title: '回春功全套',
      howTo: '同一天完成「回春初」与「回春中」即可解锁。',
      tip: '想找回活力感？本周试试一次把回春全套打完。'
    },
    en: {
      title: 'Huichun Full Set',
      howTo: 'Complete both Huichun Beginner and Intermediate on the same day.',
      tip: 'Try the full set once this week for an energy boost.'
    }
  },
  {
    code: 'combo_wuqinxi_7',
    zhTw: {
      title: '五禽戲全套',
      howTo: '同一天完成鶴、猿、虎、熊、鹿五戲即可解鎖。',
      tip: '一戲活動一臟腑，五戲練完全身通透。'
    },
    zhCn: {
      title: '五禽戏全套',
      howTo: '同一天完成鹤、猿、虎、熊、鹿五戏即可解锁。',
      tip: '一戏活动一脏腑，五戏练完全身通透。'
    },
    en: {
      title: 'Five Animal Frolics Full Set',
      howTo: 'Complete Crane, Monkey, Tiger, Bear, and Deer on the same day.',
      tip: 'Each animal wakes up a different part of the body.'
    }
  },
  {
    code: 'combo_guishou_7',
    zhTw: {
      title: '龜壽功全套',
      howTo: '同一天完成「八卦功」、「乾坤功」與「鳳翔與龜縮」即可解鎖。',
      tip: '節奏緩慢穩重，特別適合想靜心養氣的日子。'
    },
    zhCn: {
      title: '龟寿功全套',
      howTo: '同一天完成「八卦功」、「乾坤功」与「凤翔与龟缩」即可解锁。',
      tip: '节奏缓慢稳重，特别适合想静心养气的日子。'
    },
    en: {
      title: 'Guishou Full Set',
      howTo: 'Complete Bagua, Qiankun, and Phoenix & Turtle on the same day.',
      tip: 'Slow, grounding movements ideal for calm days.'
    }
  },
  {
    code: 'combo_zhengyang_7',
    zhTw: {
      title: '正陽功全套',
      howTo: '同一天完成「晨功」與「夜功」即可解鎖。',
      tip: '早晚各一段，幫身心建立穩定的日夜節奏。'
    },
    zhCn: {
      title: '正阳功全套',
      howTo: '同一天完成「晨功」与「夜功」即可解锁。',
      tip: '早晚各一段，帮身心建立稳定的日夜节奏。'
    },
    en: {
      title: 'Zhengyang Full Set',
      howTo: 'Complete both Morning and Night sets on the same day.',
      tip: 'A gentle rhythm to open your morning and close your evening.'
    }
  },
  {
    code: 'method_wuqinxi_7',
    zhTw: {
      title: '五禽戲 7 天',
      howTo: '累計練習五禽戲滿 7 天即可解鎖。',
      tip: '每天動一動五戲，讓身體越來越輕盈靈活。'
    },
    zhCn: {
      title: '五禽戏 7 天',
      howTo: '累计练习五禽戏满 7 天即可解锁。',
      tip: '每天动一动五戏，让身体越来越轻盈灵活。'
    },
    en: {
      title: 'Five Animal Frolics 7-Day Challenge',
      howTo: 'Practise Five Animal Frolics on 7 different days to unlock.',
      tip: 'A little practice each day keeps your body light and flexible.'
    }
  },
  {
    code: 'time_morning',
    zhTw: {
      title: '晨光修練',
      howTo: '連續 5 天在當地時間 05:00–07:00 完成當天正式打卡（不含補登）即可解鎖。',
      tip: '早起動一動，一整天精神都更清明。'
    },
    zhCn: {
      title: '晨光修炼',
      howTo: '连续 5 天在当地时间 05:00–07:00 完成当天正式打卡（不含补登）即可解锁。',
      tip: '早起动一动，一整天精神都更清明。'
    },
    en: {
      title: 'Morning Practice',
      howTo:
        'Log regular (non-makeup) check-ins between 05:00–07:00 local time for 5 consecutive days.',
      tip: 'Starting the day with qigong keeps your mind clear.'
    }
  },
  {
    code: 'method_dayan_7',
    zhTw: {
      title: '大雁功 7 天',
      howTo: '累計練習大雁功滿 7 天即可解鎖。',
      tip: '只要每天維持一點點，一週就能帶走這枚徽章！'
    },
    zhCn: {
      title: '大雁功 7 天',
      howTo: '累计练习大雁功满 7 天即可解锁。',
      tip: '只要每天维持一点点，一周就能带走这枚徽章！'
    },
    en: {
      title: 'Dayan 7-Day Challenge',
      howTo: 'Practise Dayan Qigong on 7 different days to unlock.',
      tip: 'Just a little each day earns this badge in a week!'
    }
  }
];

export const isoWeekNumber = (date: Date): number => {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
};

export const spotlightForDate = (date: Date = new Date()): BadgeSpotlightEntry => {
  const utc = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const epochWeek = Math.floor((utc + 3 * 86_400_000) / (7 * 86_400_000));
  const index =
    ((epochWeek % badgeSpotlights.length) + badgeSpotlights.length) % badgeSpotlights.length;
  return badgeSpotlights[index]!;
};

export const buildBadgeSpotlightMessage = (
  locale: LearnerLocale,
  date: Date = new Date()
): string => {
  const entry = spotlightForDate(date);
  if (locale === 'en') {
    return `🏆 Badge of the Week: ${entry.en.title}\n${entry.en.howTo}\n${entry.en.tip}`;
  }
  if (locale === 'zh_CN') {
    return `🏆 本周徽章推荐：${entry.zhCn.title}\n${entry.zhCn.howTo}\n${entry.zhCn.tip}`;
  }
  return `🏆 本週徽章推薦：${entry.zhTw.title}\n${entry.zhTw.howTo}\n${entry.zhTw.tip}`;
};
