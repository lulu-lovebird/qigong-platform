-- 0091_update_practice_method_english_names.sql
-- Updates core.practice_methods.name_en for the 18 updated leaf methods and
-- 6 method groups per Issue #64. Leaves the 5 Wuqinxi leaf forms, name_zh_tw,
-- sort_order, parent_id, active, standard_minutes, group rollups, badge
-- definitions, achievement rule versions, and historical journal snapshots untouched.

UPDATE core.practice_methods m
SET name_en = v.name_en
FROM (
  VALUES
    -- Leaf methods (18 updated; 5 Wuqinxi leaf forms intentionally unchanged)
    ('guishou_fengxiang_guishuo', 'leaf', 'Fèng Xiáng Yǔ Guī Suō Technique'),
    ('guishou_qiankun', 'leaf', 'Qián Kūn Technique'),
    ('guishou_bagua', 'leaf', 'Bā Guà Gōng (Eight Hexagrams)'),
    ('dayan_chu', 'leaf', 'EnerQi Beginner'),
    ('dayan_gao', 'leaf', 'EnerQi Advanced'),
    ('huichun_chu', 'leaf', 'YoungQi Beginner'),
    ('huichun_zhong', 'leaf', 'YoungQi Intermediate'),
    ('zhengyang_morning', 'leaf', 'VitalQi Morning Technique'),
    ('huanghai', 'leaf', 'FlowQi'),
    ('zhengyang_night', 'leaf', 'VitalQi Night Technique'),
    ('jinggong_zhoutian', 'leaf', 'Circulatory Tranquility Technique'),
    ('jinggong_songjing', 'leaf', 'Stillness Technique'),
    ('lotus', 'leaf', 'LotusQi'),
    ('jinggong_qixing', 'leaf', 'Bio-Alignment Technique'),
    ('liuyin', 'leaf', 'Sound Therapy'),
    ('heqi', 'leaf', 'HarmonyQi'),
    ('sanwo', 'leaf', 'Sanwo Technique'),
    ('wujing_shenghua', 'leaf', 'Stillness 5'),
    -- Method groups (6)
    ('guishou', 'group', 'Turtle Longevity'),
    ('dayan', 'group', 'EnerQi'),
    ('huichun', 'group', 'YoungQi'),
    ('zhengyang', 'group', 'VitalQi'),
    ('wuqinxi', 'group', 'Five Elements Rejuvenation Technique'),
    ('jinggong', 'group', 'Tranquility Technique')
) AS v(code, method_type, name_en)
WHERE m.code = v.code
  AND m.method_type = v.method_type;
