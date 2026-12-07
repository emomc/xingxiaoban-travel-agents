# 由 03 的五个原节点组成的非交互验收脚本。输入：handoffJson。

from datetime import date
from datetime import date, timedelta
import hashlib
import json
import re
import unicodedata

dem_EMPTY = {'', 'null', 'none', 'undefined', '未提供', '未提及'}

dem_UNDECIDED = {'待定', '未定', '不确定', '还没定', '没想好', '尚未确定', '还没选', '尚未选定', '目的地未定'}

dem_NUMBERS = {char: i for i, char in enumerate('零一二三四五六七八九')}

dem_NUMBERS['两'] = 2

def dem_get_param(args, name):
    params = getattr(args, 'params', args)
    if isinstance(params, dict) and 'params' in params:
        params = params['params']

    def read(key):
        return params.get(key) if isinstance(params, dict) else getattr(params, key, None)
    value = read(name)
    return read('@' + name) if value is None or value == '' else value

def dem_parse_selection(value):
    for _ in range(4):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except (TypeError, ValueError):
                return {}
        elif isinstance(value, dict):
            if 'selectionJson' in value and 'selectedDestination' not in value:
                value = value['selectionJson']
            else:
                return value
        else:
            return {}
    return value if isinstance(value, dict) else {}

def dem_clean_text(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return None if value.casefold() in dem_EMPTY else value

def dem_decided_text(value):
    value = dem_clean_text(value)
    return None if value and value.rstrip('。！!，,？?') in dem_UNDECIDED else value

def dem_positive_count(value):
    if type(value) is int:
        return value if value > 0 else None
    text = unicodedata.normalize('NFKC', dem_clean_text(value) or '')
    text = re.sub('\\s+', '', text)
    match = re.fullmatch('([0-9]{1,6}|[一二两三四五六七八九十]{1,3})(?:天|人|名|名师生)?', text)
    if not match:
        return None
    number = match.group(1)
    if number.isdigit():
        parsed = int(number)
    elif number in dem_NUMBERS:
        parsed = dem_NUMBERS[number]
    elif re.fullmatch('[一二两三四五六七八九]?十[一二三四五六七八九]?', number):
        tens, _, ones = number.partition('十')
        parsed = 10 * dem_NUMBERS.get(tens, 1) + dem_NUMBERS.get(ones, 0)
    else:
        return None
    return parsed if parsed > 0 else None

def dem_included_value(value):
    if type(value) is bool:
        return value
    text = re.sub('\\s+', '', dem_clean_text(value) or '').casefold().rstrip('。！!，,')
    if text in {'false', '不包含', '不含', '不计入', '不包括', '不含往返', '不包含往返', '不包含往返交通', '往返另计'}:
        return False
    if text in {'true', '包含', '含', '计入', '包括', '含往返', '包含往返', '包含往返交通', '往返计入'}:
        return True
    return None

def dem_exact_date(value):
    text = unicodedata.normalize('NFKC', dem_clean_text(value) or '')
    match = re.fullmatch('([0-9]{4})\\s*(?:年|[-/.])\\s*([0-9]{1,2})\\s*(?:月|[-/.])\\s*([0-9]{1,2})\\s*(?:日|号)?', text)
    if not match:
        return None
    try:
        return date(*(int(part) for part in match.groups())).isoformat()
    except ValueError:
        return None

def dem_preference_text(value):
    if isinstance(value, list):
        parts = [dem_clean_text(item) for item in value]
        return '；'.join((part for part in parts if part)) or None
    return dem_clean_text(value)

async def dem_main(args):
    previous = dem_parse_selection(dem_get_param(args, 'selectionJson'))
    old = previous.get('conditions')
    old = old if isinstance(old, dict) else {}
    previous_missing = previous.get('missingFields')
    fillable = set((item for item in previous_missing if isinstance(item, str))) if isinstance(previous_missing, list) else set()
    raw = dem_get_param(args, 'supplementRaw')
    if isinstance(raw, str):
        wrapped = re.fullmatch('\\x60{3}(?:json)?\\s*(.*?)\\s*\\x60{3}', raw.strip(), flags=re.I | re.S)
        if wrapped:
            raw = wrapped[1]
    supplement = dem_parse_selection(raw)

    def current_value(name):
        explicit = dem_get_param(args, name)
        if explicit is not None and explicit != '':
            return explicit
        if name in {'selectedDestination', 'tripDays', 'studyDirection'} and name in fillable:
            return supplement.get(name)
        return None

    def merge(name, normalize=dem_clean_text):
        current = normalize(current_value(name))
        return current if current is not None else normalize(old.get(name))
    old_city = dem_decided_text(previous.get('selectedDestination')) if previous.get('status') in (None, '', 'selected') else None
    city = dem_decided_text(current_value('selectedDestination')) or old_city
    direction = dem_decided_text(current_value('studyDirection')) or dem_decided_text(previous.get('studyDirection'))
    current_date = dem_clean_text(dem_get_param(args, 'travelDate'))
    old_date = dem_clean_text(old.get('travelDate'))
    travel_date = current_date or old_date
    date_exact = dem_exact_date(travel_date)
    if date_exact is None and (current_date is None or current_date == old_date):
        date_exact = dem_exact_date(old.get('travelDateExact'))
    budget = merge('budget')
    old_budget = dem_clean_text(old.get('budget'))
    same_budget = budget is not None and budget == old_budget
    inherited_limit = old.get('budgetLimit') if same_budget else None
    budget_limit = inherited_limit if type(inherited_limit) in (int, float) and 0 <= inherited_limit < float('inf') else None
    inherited_basis = dem_clean_text(old.get('budgetBasis')) if same_budget else None
    raw_constraints = old.get('hardConstraints')
    hard_constraints = []
    if isinstance(raw_constraints, list):
        hard_constraints = list(dict.fromkeys((item for raw in raw_constraints if (item := dem_clean_text(raw)))))
        if budget != old_budget and old_budget in hard_constraints:
            hard_constraints.remove(old_budget)
    conditions = {'departCity': merge('departCity'), 'tripDays': merge('tripDays', dem_positive_count), 'travelDate': travel_date, 'travelDateExact': date_exact, 'travelTimeIncluded': merge('travelTimeIncluded', dem_included_value), 'groupSize': merge('groupSize', dem_positive_count), 'studentStage': merge('studentStage'), 'budget': budget, 'budgetLimit': budget_limit, 'budgetBasis': inherited_basis if inherited_basis in {'per_person', 'group_total'} else None, 'returnBy': merge('returnBy'), 'preference': merge('preference', dem_preference_text), 'hardConstraints': hard_constraints}
    checks = [('selectedDestination', city, '这次研学去哪个城市？'), ('tripDays', conditions['tripDays'], '这次计划安排几天？'), ('studyDirection', direction, '这次研学想重点学习或体验什么？')]
    missing = [key for key, value, _ in checks if value is None]
    status = 'need_input' if missing else 'ready'
    demand = {'schemaVersion': 'spot-demand-v1', 'selectedDestination': city, 'studyDirection': direction, 'conditions': conditions, 'missingFields': missing}
    return {'demandJson': json.dumps(demand, ensure_ascii=False), 'requirementStatus': status, 'questionText': ' '.join((question for _, value, question in checks if value is None))}

rtn_DAY = 24 * 60

rtn_PROTECTED = {'breakfast': '早餐', 'lunch': '午餐', 'rest': '午休', 'dinner': '晚餐', 'sleep': '住宿休息'}

rtn_PERIODS = {'AM': '上午活动', 'PM': '下午活动', 'EVENING': '晚间活动'}

rtn_MEALS = ('breakfast', 'lunch', 'dinner')

def rtn_get_param(args, name):
    params = getattr(args, 'params', args)
    if isinstance(params, dict) and 'params' in params:
        params = params['params']
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

def rtn_read_object(value, marker, wrappers):
    for _ in range(5):
        if isinstance(value, dict):
            if marker in value:
                return value
            wrapped = next((value[k] for k in wrappers if value.get(k) not in (None, '')), None)
            if wrapped is None:
                return value
            value = wrapped
        elif isinstance(value, str):
            text = value.strip().lstrip('\ufeff').strip()
            fenced = re.fullmatch('```(?:json)?\\s*([\\s\\S]*?)\\s*```', text, flags=re.I)
            try:
                value = json.loads(fenced.group(1) if fenced else text)
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None

def rtn_minute(value, label):
    text = unicodedata.normalize('NFKC', value).strip() if isinstance(value, str) else ''
    m = re.fullmatch('([0-9]{1,2}):([0-9]{2})', text)
    if not m or int(m[1]) > 23 or int(m[2]) > 59:
        raise ValueError(f'{label}的时间格式无效，请使用 HH:mm。')
    return int(m[1]) * 60 + int(m[2])

def rtn_clock(value):
    h, m = divmod(value % rtn_DAY, 60)
    return f'{h:02d}:{m:02d}'

def rtn_overlap(a, b):
    return max(a[0], b[0]) < min(a[1], b[1])

def rtn_day_segments(start, end):
    if end <= rtn_DAY:
        return [(start, end)]
    return [(start, rtn_DAY), (0, end - rtn_DAY)]

def rtn_protected_windows(rows, day_specific=False, previous_sleep=None, last_day=False):
    if not isinstance(rows, list):
        raise ValueError('作息中没有收到用餐和休息时间。')
    windows, occupied, starts = ([], [], {})
    if day_specific and previous_sleep and (previous_sleep.get('endDayOffset') == 1):
        wake = rtn_minute(previous_sleep['end'], rtn_PROTECTED['sleep'])
        if wake:
            occupied.append(('sleep', (0, wake)))
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('有一项用餐或休息时间的格式不正确。')
        kind = str(row.get('type', '')).strip().lower()
        if kind not in rtn_PROTECTED:
            raise ValueError('作息中包含无法识别的用餐或休息项目。')
        label = rtn_PROTECTED[kind]
        if kind in starts:
            raise ValueError(f'{label}设置了两次，请保留一个时段。')
        start, end = (rtn_minute(row.get('start'), label), rtn_minute(row.get('end'), label))
        offset = row.get('endDayOffset', 0)
        if isinstance(offset, str) and offset.strip() in ('0', '1'):
            offset = int(offset)
        if type(offset) is not int or offset not in (0, 1) or (offset == 1 and kind != 'sleep'):
            raise ValueError(f'{label}的跨日设置不正确。只有住宿休息可延续到次日。')
        end += offset * rtn_DAY
        if not 0 < end - start < rtn_DAY:
            raise ValueError(f'{label}的结束时间必须晚于开始时间；跨夜休息请将结束日期设为次日。')
        segments = rtn_day_segments(start, end)
        if day_specific and kind == 'sleep':
            segments = [] if last_day else segments[:1]
        for other, span in occupied:
            if any((rtn_overlap(segment, span) for segment in segments)):
                raise ValueError(f'{label}和{rtn_PROTECTED[other]}的时间重叠，请调整。')
        starts[kind] = start
        occupied.extend(((kind, segment) for segment in segments))
        window = {'type': kind, 'start': rtn_clock(start), 'end': rtn_clock(end), 'endDayOffset': offset}
        if kind == 'sleep':
            window['appliesTo'] = 'overnight_only'
        windows.append(window)
    missing = [rtn_PROTECTED[kind] for kind in rtn_MEALS if kind not in starts]
    if missing:
        raise ValueError(f"作息缺少{'、'.join(missing)}时间。")
    if not starts['breakfast'] < starts['lunch'] < starts['dinner']:
        raise ValueError('三餐的时间顺序不正确，请按早餐、午餐、晚餐排列。')
    windows.sort(key=lambda item: item['start'])
    return (windows, [span for _, span in occupied])

def rtn_subtract_blockers(span, blockers):
    pieces = [span]
    for left, right in sorted(blockers):
        remainder = []
        for start, end in pieces:
            if not rtn_overlap((start, end), (left, right)):
                remainder.append((start, end))
            else:
                if start < left:
                    remainder.append((start, left))
                if right < end:
                    remainder.append((right, end))
        pieces = remainder
    return pieces

def rtn_activity_windows(rows, occupied):
    if not isinstance(rows, list):
        raise ValueError('作息中没有收到活动时段列表。')
    windows, notes, seen = ({}, [], set())
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('有一项活动时段的格式不正确。')
        period = str(row.get('period', '')).strip().upper()
        if period not in rtn_PERIODS or period in seen:
            raise ValueError('上午、下午或晚间活动时段无法识别，或被重复设置。')
        seen.add(period)
        label = rtn_PERIODS[period]
        start, end = (rtn_minute(row.get('start'), label), rtn_minute(row.get('end'), label))
        if start >= end or str(row.get('endDayOffset', 0)) != '0':
            raise ValueError(f'{label}的开始和结束应在同一天，结束应晚于开始。')
        choices = rtn_subtract_blockers((start, end), occupied)
        if not choices:
            notes.append(f'{label}与用餐或休息时间重合，这一段先留空。')
            continue
        a, b = max(choices, key=lambda span: (span[1] - span[0], -span[0]))
        if (a, b) != (start, end):
            notes.append(f'{label}已调整为 {rtn_clock(a)}–{rtn_clock(b)}，给用餐和休息留出时间。')
        windows[period] = {'period': period, 'start': rtn_clock(a), 'end': rtn_clock(b), 'optional': period == 'EVENING' or row.get('optional') is True}
    result = [windows[period] for period in rtn_PERIODS if period in windows]
    for previous, current in zip(result, result[1:]):
        if previous['end'] > current['start']:
            raise ValueError(f"{rtn_PERIODS[previous['period']]}和{rtn_PERIODS[current['period']]}时间重叠或顺序有误。")
    return (result, notes)

def rtn_display_text(value):
    if not isinstance(value, str):
        return ''
    return ' '.join(value.split())[:160].translate(str.maketrans('*`<>[]', '＊｀＜＞［］')).rstrip('。！？')

def rtn_invalid(message):
    return {'routineJson': json.dumps({'status': 'invalid_routine', 'errors': [message]}, ensure_ascii=False), 'routineText': f'这份作息需要调整：{message}', 'routineStatus': 'invalid_routine'}

def rtn_revise_windows(draft, patch, trip_days):
    if patch is None:
        raise ValueError('没有读取到可应用的修改，请重新填写。')
    questions = patch.get('questions')
    if isinstance(questions, list):
        questions = [rtn_display_text(item) for item in questions]
        questions = [item for item in questions if item]
        if questions:
            raise ValueError('；'.join(questions[:2]))
    rows = patch.get('patches')
    if not isinstance(rows, list) or not rows or len(rows) > 30:
        raise ValueError('请填写要调整的日期、用餐或休息类型和起止时间。')
    if isinstance(trip_days, str) and trip_days.strip().isdigit():
        trip_days = int(trip_days)
    if type(trip_days) is not int or not 1 <= trip_days <= 30:
        raise ValueError('请先确定行程天数，再修改作息。')
    old_protected, _ = rtn_protected_windows(draft.get('protectedWindows'))
    old_base = {row['type']: row for row in old_protected}
    new_base = dict(old_base)
    override_types = {}
    for item in draft.get('dayOverrides') or []:
        if not isinstance(item, dict) or type(item.get('dayIndex')) is not int or (not 1 <= item['dayIndex'] <= trip_days):
            raise ValueError('原来的单日作息无法读取，请先确认原作息。')
        day = item['dayIndex']
        protected, _ = rtn_protected_windows(item.get('protectedWindows'), day_specific=True, last_day=day == trip_days)
        types = item.get('changedTypes')
        explicit = set(types) if isinstance(types, list) and all((isinstance(k, str) for k in types)) else None
        override_types[day] = {row['type']: row for row in protected if (row['type'] in explicit if explicit is not None else old_base.get(row['type']) != row)}
    seen, touches = (set(), {})
    for item in rows:
        if not isinstance(item, dict):
            raise ValueError('有一项修改无法读取。')
        day = item.get('dayIndex')
        kind = item.get('type')
        if day is not None and (type(day) is not int or not 1 <= day <= trip_days):
            raise ValueError(f'修改超出这次 {trip_days} 天行程，请核对日期。')
        if not isinstance(kind, str) or kind not in rtn_PROTECTED or (day, kind) in seen:
            raise ValueError('有一项作息类型无效，或同一个时段改了两次。')
        if kind == 'sleep' and (trip_days == 1 or day == trip_days):
            raise ValueError('当天未安排住宿夜，请核对想修改的是哪一晚。')
        seen.add((day, kind))
        touched = touches.setdefault(day, [])
        touched.append(kind)
        raw_window = {'type': kind, 'start': item.get('start'), 'end': item.get('end'), 'endDayOffset': item.get('endDayOffset', 0)}
        if day is None:
            new_base[kind] = raw_window
        else:
            override_types.setdefault(day, {})[kind] = raw_window
    proposed = draft.get('activityTemplate', draft.get('proposedActivityWindows'))
    base_windows, occupied = rtn_protected_windows(list(new_base.values()))
    base_activities, _ = rtn_activity_windows(proposed, occupied)
    merged = {row['type']: row for row in base_windows}
    overrides = []
    previous_sleep = None
    for day in range(1, trip_days + 1):
        edits = override_types.get(day, {})
        all_windows = dict(merged, **edits)
        try:
            windows, blocked = rtn_protected_windows(list(all_windows.values()), day_specific=True, previous_sleep=previous_sleep, last_day=day == trip_days)
            activities, _ = rtn_activity_windows(proposed, blocked)
        except ValueError as error:
            raise ValueError(f'第 {day} 天：{error}') from error
        if edits or activities != base_activities:
            overrides.append({'dayIndex': day, 'protectedWindows': windows, 'proposedActivityWindows': activities, 'changedTypes': list(edits)})
        previous_sleep = next((row for row in windows if row['type'] == 'sleep'), None)
    return (base_windows, base_activities, overrides, touches)

async def rtn_main(args):
    raw = rtn_get_param(args, 'routineRaw')
    if raw is None or raw == '':
        raw = rtn_get_param(args, 'finalContent') or rtn_get_param(args, 'output')
    draft = rtn_read_object(raw, 'protectedWindows', ('finalContent', 'output', 'routineJson'))
    if draft is None:
        return rtn_invalid('没有读到完整的作息数据，请重新生成作息建议。')
    demand = rtn_read_object(rtn_get_param(args, 'demandJson'), 'conditions', ('demandJson',))
    conditions = demand.get('conditions') if isinstance(demand, dict) else None
    if not isinstance(conditions, dict):
        return rtn_invalid('没有收到整理后的出行条件，请先确认出行需求。')
    override_days = []
    touches = {}
    try:
        protected, occupied = rtn_protected_windows(draft.get('protectedWindows'))
        activity_template, _ = rtn_activity_windows(draft.get('activityTemplate', draft.get('proposedActivityWindows')), [])
        activities, adjustments = rtn_activity_windows(activity_template, occupied)
        patch_raw = rtn_get_param(args, 'routinePatchRaw')
        if patch_raw is not None:
            patch = rtn_read_object(patch_raw, 'patches', ('finalContent', 'output', 'data'))
            protected, activities, override_days, touches = rtn_revise_windows(draft, patch, conditions.get('tripDays'))
    except ValueError as error:
        return rtn_invalid(str(error))
    kinds = {row['type'] for row in protected}
    pending = []
    if 'rest' not in kinds:
        pending.append('这份草案未设午休，请确认是否需要保留午休。')
    if 'sleep' not in kinds and conditions.get('tripDays') not in (1, '1'):
        pending.append('如需住宿，建议 21:30–次日 07:00 休息；住宿日期待确认。')
    included = conditions.get('travelTimeIncluded')
    if included is True or included == '包含':
        pending.append('行程包含往返，首日到达和末日离开时间待交通确认。')
    elif included is not False and included != '不包含':
        pending.append('天数是否包含往返待确认。')
    return_by = rtn_display_text(conditions.get('returnBy'))
    if return_by:
        pending.append(f'返校要求：{return_by}。末日活动需预留返程和到校接驳时间。')
    note = '这是一份可修改的团队作息建议。活动时段是建议空档，实际可用时间需结合交通与开放安排。'
    city = rtn_display_text(demand.get('selectedDestination'))
    lines = [f'{city} · 师生团队作息建议' if city else '师生团队作息建议', '以下为目的地当地时间。', '', '吃饭与休息']
    for row in protected:
        end_prefix = '次日 ' if row['endDayOffset'] else ''
        extra = '（仅住宿夜）' if row['type'] == 'sleep' else ''
        lines.append(f"{row['start']}–{end_prefix}{row['end']}  {rtn_PROTECTED[row['type']]}{extra}")
    lines += ['', '可安排活动的建议时段']
    for row in activities:
        extra = '（可选）' if row['optional'] else ''
        lines.append(f"{row['start']}–{row['end']}  {rtn_PERIODS[row['period']]}{extra}")
    if not activities:
        lines.append('当前未留出活动时段，可以修改作息后再安排。')
    if touches:
        lines.extend(['', '本轮修改'])
        changed_days = {row['dayIndex']: row for row in override_days}
        for day, kinds in sorted(touches.items(), key=lambda item: item[0] or 0):
            row_set = protected if day is None else changed_days[day]['protectedWindows']
            title = '每日通用' if day is None else f'第 {day} 天'
            windows = [f"{rtn_PROTECTED[row['type']]} {row['start']}–{('次日 ' if row['endDayOffset'] else '')}{row['end']}" for row in row_set if row['type'] in kinds]
            lines.append(f"{title}：{'；'.join(windows)}")
            if day is not None:
                activity = changed_days[day]['proposedActivityWindows']
                labels = [f"{rtn_PERIODS[row['period']]} {row['start']}–{row['end']}" for row in activity]
                lines.append('活动时段：' + ('；'.join(labels) or '未留出活动时段'))
    preference = rtn_display_text(conditions.get('preference'))
    if preference:
        lines.extend(['', f'已记录的要求：{preference}。请核对是否已体现在作息里。'])
    if adjustments or pending:
        lines.extend(['', '需要留意', *(f'· {item}' for item in adjustments + pending)])
    lines.extend(['', note])
    routine = {'schemaVersion': 'routine-v1', 'basis': 'team_template', 'timeBasis': 'destination_local', 'confirmed': False, 'protectedWindows': protected, 'proposedActivityWindows': activities, 'activityTemplate': activity_template, 'dayOverrides': override_days, 'evidenceIds': [], 'pendingChecks': pending, 'adjustments': adjustments, 'userFacingNote': note}
    return {'routineJson': json.dumps(routine, ensure_ascii=False), 'routineText': '\n'.join(lines), 'routineStatus': 'ready'}

dys_PERIODS = {'AM': '上午', 'PM': '下午', 'EVENING': '晚上'}

dys_WEEKDAYS = dict(zip('一二三四五六日天', (0, 1, 2, 3, 4, 5, 6, 6)))

dys_WEEKDAY_RE = re.compile('(?:周|星期|礼拜)\\s*([一二三四五六日天])')

dys_WEEK_SHIFT_RE = re.compile('(?:下下|下|上上|上)\\s*(?:周|星期|礼拜)')

dys_DATE_RE = re.compile('(?<![0-9])([0-9]{4})(?:年|[-/.])([0-9]{1,2})(?:月|[-/.])([0-9]{1,2})(?:日|号)?(?![0-9])')

dys_TIME_RE = re.compile('(?<![0-9])(凌晨|早上|上午|中午|下午|傍晚|晚上|夜间|午夜)?\\s*([0-9]{1,2})(?::([0-9]{2})(?![0-9])|[点时](?:\\s*([0-9]{1,2})(?:分)?|\\s*(半))?)')

dys_MAX_DAYS = 30

def dys_get_param(args, name):
    params = getattr(args, 'params', args)
    if isinstance(params, dict) and 'params' in params:
        params = params['params']
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

def dys_object_value(value, marker, wrapper):
    for _ in range(4):
        if isinstance(value, dict):
            if marker in value or wrapper not in value:
                return value
            value = value[wrapper]
        elif isinstance(value, str):
            try:
                value = json.loads(value.strip().lstrip('\ufeff'))
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None

def dys_text(value):
    return value.strip() if isinstance(value, str) else ''

def dys_included_value(value):
    if type(value) is bool:
        return value
    value = dys_text(value).lower()
    if value in {'true', '包含', '含往返', '包含往返'}:
        return True
    if value in {'false', '不包含', '不含往返', '往返另计'}:
        return False
    return None

def dys_date_from_match(match):
    if match:
        try:
            return date(*(int(part) for part in match.groups()))
        except ValueError:
            pass
    return None

def dys_deadline_minute(value):
    matches = list(dys_TIME_RE.finditer(value))
    if len(matches) != 1:
        return None
    part, hour_text, colon_min, unit_min, half = matches[0].groups()
    hour = int(hour_text)
    dys_minute = 30 if half else int(colon_min or unit_min or '0')
    if hour > 23 or dys_minute > 59:
        return None
    if part in {'下午', '傍晚', '晚上', '夜间'} and 1 <= hour < 12:
        hour += 12
    elif part in {'凌晨', '午夜'} and hour == 12:
        hour = 0
    elif part in {'凌晨', '早上', '上午', '午夜'} and hour >= 12:
        return None
    elif part == '中午' and hour not in (11, 12, 13):
        return None
    elif not part and 1 <= hour <= 12 and (not (colon_min and len(hour_text) == 2)):
        return None
    return hour * 60 + dys_minute

def dys_return_cutoff(conditions, first_date, days, included):
    if included is not True:
        return None
    raw = unicodedata.normalize('NFKC', dys_text(conditions.get('returnBy')))
    if re.search('不早于|之后|以后', raw):
        return None
    limit = dys_deadline_minute(raw)
    if limit is None:
        return None
    date_parts = list(dys_DATE_RE.finditer(raw))
    weekdays = {dys_WEEKDAYS[item] for item in dys_WEEKDAY_RE.findall(raw)}
    relative = re.search('第\\s*([0-9]{1,2}|[一二三四五六七八九十])\\s*天', raw)
    if date_parts:
        cutoff_date = dys_date_from_match(date_parts[0]) if len(date_parts) == 1 else None
        if not first_date or not cutoff_date:
            return None
        index = (cutoff_date - first_date).days + 1
        if weekdays and weekdays != {cutoff_date.weekday()}:
            return None
        basis = 'explicit_date'
    elif relative and (not weekdays):
        token = relative[1]
        index = int(token) if token.isdigit() else '〇一二三四五六七八九十'.index(token)
        if index < 1:
            return None
        basis = 'explicit_day'
    elif weekdays:
        if len(weekdays) != 1:
            return None
        weekday = next(iter(weekdays))
        travel_date = dys_text(conditions.get('travelDate'))
        shift = dys_WEEK_SHIFT_RE.search(raw)
        if shift:
            departure_shift = dys_WEEK_SHIFT_RE.search(travel_date)
            if not departure_shift or re.sub('\\s+', '', departure_shift[0]) != re.sub('\\s+', '', shift[0]):
                return None
        start_weekdays = {dys_WEEKDAYS[item] for item in dys_WEEKDAY_RE.findall(travel_date)}
        if first_date or len(start_weekdays) == 1:
            start_weekday = first_date.weekday() if first_date else next(iter(start_weekdays))
            matches = [i for i in range(1, days + 1) if (start_weekday + i - 1) % 7 == weekday]
            if len(matches) != 1:
                return None
            index, basis = (matches[0], 'weekday_in_trip')
        elif days == 2 and weekday == 6 and ('周末' in travel_date):
            index, basis = (2, 'relative_weekend')
        else:
            return None
    elif re.search('[0-9]{1,2}月|[0-9]{1,2}[日号]|明天|后天|次日', raw):
        return None
    else:
        index, basis = (days, 'return_day')
    return {'dayIndex': index, 'minute': limit, 'basis': basis} if index <= days else None

def dys_minute(value):
    match = re.fullmatch('([01][0-9]|2[0-3]):([0-5][0-9])', dys_text(value))
    if not match:
        raise ValueError('作息里有无法识别的时间，请先重新校验作息。')
    return int(match[1]) * 60 + int(match[2])

def dys_clock(value):
    hour, minute_value = divmod(value, 60)
    return f'{hour:02d}:{minute_value:02d}'

def dys_routine_windows(routine):
    protected = routine.get('protectedWindows')
    proposed = routine.get('proposedActivityWindows')
    if not isinstance(protected, list) or not isinstance(proposed, list):
        raise ValueError('没有收到校验后的作息，请先完成作息确认。')
    if not all((isinstance(row, dict) for row in protected)):
        raise ValueError('用餐或休息时段需要重新校验。')
    by_period = {}
    for row in proposed:
        if not isinstance(row, dict):
            raise ValueError('活动时段需要重新校验。')
        period = dys_text(row.get('period'))
        start, end = (dys_minute(row.get('start')), dys_minute(row.get('end')))
        if period not in dys_PERIODS or period in by_period or start >= end:
            raise ValueError('活动时段重复或时间有误，请先重新校验作息。')
        by_period[period] = (start, end, period == 'EVENING' or row.get('optional') is True)
    return (protected, by_period)

def dys_build_slot(day_index, period, proposed, pending_transport, cutoff):
    slot = {'slotId': f'D{day_index:02d}-{period}', 'period': period, 'start': None, 'end': None, 'availableStart': None, 'availableEnd': None, 'availabilityStatus': 'not_in_template', 'optional': period == 'EVENING', 'askCount': False, 'requestedCount': None}
    if proposed is None:
        return slot
    start, end, optional = proposed
    slot.update(start=dys_clock(start), end=dys_clock(end), optional=optional)
    if cutoff and (day_index > cutoff['dayIndex'] or (day_index == cutoff['dayIndex'] and start >= cutoff['minute'])):
        slot['availabilityStatus'] = 'closed_for_return'
        return slot
    if cutoff and day_index == cutoff['dayIndex'] and (end > cutoff['minute']):
        slot['end'] = dys_clock(cutoff['minute'])
    slot.update(availabilityStatus='pending_transport' if pending_transport else 'template_only', askCount=True)
    return slot

def dys_question(days):
    available = {slot['period'] for day in days for slot in day['slots'] if slot['askCount']}
    if not available:
        return '目前没有可询问的活动时段。请检查返校截止或修改作息后再安排景点。'
    counts = {'AM': 1, 'PM': 2, 'EVENING': 0}
    sample = '，'.join((f'{label} {counts[key]} 个' for key, label in dys_PERIODS.items() if key in available))
    lines = ['按刚确认的作息，你希望每天各时段去几个景点？', f'例如「{sample}」。不安排的时段填 0。']
    if len(days) > 1:
        lines.append('有哪一天不同，可以直接写第几天、哪个时段、想去几个。也可以一起说片区或活动偏好。')
    if len(days) <= 4:
        for day in days:
            active = [dys_PERIODS[slot['period']] for slot in day['slots'] if slot['askCount']]
            closed = [dys_PERIODS[slot['period']] for slot in day['slots'] if slot['availabilityStatus'] == 'closed_for_return']
            line = f"第 {day['dayIndex']} 天：" + ('、'.join(active) + '可先填写意向' if active else '不安排景点')
            if closed:
                line += '；' + '、'.join(closed) + '留给返程'
            lines.append(line + '。')
    else:
        affected = [str(day['dayIndex']) for day in days if any((slot['availabilityStatus'] == 'closed_for_return' for slot in day['slots']))]
        if affected:
            shown = '、'.join(affected[:4])
            lines.append(f"第 {shown} 天{('等日期' if len(affected) > 4 else '')}有时段需留给返程。")
    if any((slot['availabilityStatus'] == 'pending_transport' for day in days for slot in day['slots'])):
        lines.append('往返时段还待交通确认，这里先收集想去几个景点。')
    return '\n'.join(lines)

def dys_failure(message):
    return {'daySlotsJson': json.dumps({'days': [], 'errors': [message]}, ensure_ascii=False), 'confirmedRoutineJson': '', 'slotQuestionText': message, 'slotsStatus': 'invalid_input'}

async def dys_main(args):
    demand = dys_object_value(dys_get_param(args, 'demandJson'), 'conditions', 'demandJson')
    routine = dys_object_value(dys_get_param(args, 'routineJson'), 'protectedWindows', 'routineJson')
    conditions = demand.get('conditions') if isinstance(demand, dict) else None
    if not isinstance(conditions, dict) or not isinstance(routine, dict):
        return dys_failure('没有收到出行需求或作息，请先完成作息确认。')
    count = conditions.get('tripDays')
    if isinstance(count, str) and re.fullmatch('[0-9]{1,3}', count.strip()):
        count = int(count)
    if type(count) is not int or not 1 <= count <= dys_MAX_DAYS:
        return dys_failure(f'请先确认 1 至 {dys_MAX_DAYS} 天的行程天数；更长行程可分段安排。')
    included = dys_included_value(conditions.get('travelTimeIncluded'))
    first_date = dys_date_from_match(dys_DATE_RE.fullmatch(dys_text(conditions.get('travelDateExact')))) if included is True else None
    cutoff = dys_return_cutoff(conditions, first_date, count, included)
    overrides = {}
    days = []
    try:
        common = dys_routine_windows(routine)
        rows = routine.get('dayOverrides', [])
        if not isinstance(rows, list):
            raise ValueError('单日作息修改需要重新校验。')
        for row in rows:
            index = row.get('dayIndex') if isinstance(row, dict) else None
            if type(index) is not int or not 1 <= index <= count or index in overrides:
                raise ValueError('单日作息修改的天数无效或重复。')
            overrides[index] = dys_routine_windows(row)
        for index in range(1, count + 1):
            protected, proposed = overrides.get(index, common)
            needs_transport = included is not False and index in (1, count)
            if cutoff and index == cutoff['dayIndex']:
                needs_transport = True
            local_date = (first_date + timedelta(days=index - 1)).isoformat() if first_date else None
            sleep = next((row for row in protected if row.get('type') == 'sleep'), None)
            overnight = dict(sleep, appliesTo='overnight_only', availabilityStatus='conditional_overnight') if sleep and index < count else None
            days.append({'dayIndex': index, 'localDate': local_date, 'protectedWindows': [row for row in protected if row.get('type') != 'sleep'], 'overnightWindow': overnight, 'slots': [dys_build_slot(index, period, proposed.get(period), needs_transport, cutoff) for period in dys_PERIODS]})
    except OverflowError:
        return dys_failure('行程日期超出可安排范围，请检查出行日期和天数。')
    except ValueError as error:
        return dys_failure(str(error))
    has_slots = any((slot['askCount'] for day in days for slot in day['slots']))
    status = 'ready' if has_slots else 'no_available_slots'
    plan = {'schemaVersion': 'day-slots-v1', 'selectedDestination': demand.get('selectedDestination'), 'studyDirection': demand.get('studyDirection'), 'tripDays': count, 'travelDate': conditions.get('travelDate'), 'travelDateExact': conditions.get('travelDateExact'), 'travelTimeIncluded': included, 'returnBy': conditions.get('returnBy'), 'returnCutoff': {'dayIndex': cutoff['dayIndex'], 'time': dys_clock(cutoff['minute']), 'basis': cutoff['basis']} if cutoff else None, 'days': days}
    accepted = dict(routine, confirmed=True)
    return {'daySlotsJson': json.dumps(plan, ensure_ascii=False), 'confirmedRoutineJson': json.dumps(accepted, ensure_ascii=False), 'slotQuestionText': dys_question(days), 'slotsStatus': status}

qty_PERIODS = {'AM': '上午', 'PM': '下午', 'EVENING': '晚上'}

qty_FIELDS = ('requestedCount', 'areaPreference', 'themePreference')

def qty_get_param(args, name):
    params = getattr(args, 'params', args)
    if isinstance(params, dict) and 'params' in params:
        params = params['params']
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

def qty_read_object(value, markers, wrappers):
    for _ in range(5):
        if isinstance(value, dict):
            if any((key in value for key in markers)):
                return value
            nested = next((value[k] for k in wrappers if value.get(k) not in (None, '')), None)
            if nested is None:
                return value
            value = nested
        elif isinstance(value, str):
            text = value.strip().lstrip('\ufeff').strip()
            fence = re.fullmatch('```(?:json)?\\s*([\\s\\S]*?)\\s*```', text, flags=re.I)
            try:
                value = json.loads(fence[1] if fence else text)
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None

def qty_clean_text(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return None if value.casefold() in {'', 'null', 'none', 'undefined'} else value

def qty_visible_text(value, limit=140):
    value = ' '.join((qty_clean_text(value) or '').split())[:limit]
    return value.translate(str.maketrans('*`<>[]', '＊｀＜＞［］'))

def qty_integer(value, count=False):
    if type(value) is int:
        return value if value >= 0 else None
    value = unicodedata.normalize('NFKC', qty_clean_text(value) or '')
    rule = '([0-9]{1,6})(?:\\s*[个处])?' if count else '([0-9]{1,3})'
    match = re.fullmatch(rule, value)
    return int(match[1]) if match else None

def qty_label(day_index, period):
    return (f'第 {day_index} 天' if day_index is not None else '每天') + qty_PERIODS[period]

def qty_plan_days(plan):
    rows = plan.get('days') if isinstance(plan, dict) else None
    if not isinstance(rows, list) or not rows:
        raise ValueError('没有收到每日活动时段，请先生成活动时段。')
    days, indices, slot_keys, ids = ([], set(), set(), set())
    for day in rows:
        index = day.get('dayIndex') if isinstance(day, dict) else None
        if type(index) is not int or index < 1 or index in indices or (not isinstance(day.get('slots'), list)):
            raise ValueError('每日时段的天数或格式有误，请重新生成活动时段。')
        indices.add(index)
        by_period = {}
        for slot in day['slots']:
            if not isinstance(slot, dict):
                raise ValueError('有一段活动时段无法读取，请重新生成。')
            period, slot_id = (slot.get('period'), qty_clean_text(slot.get('slotId')))
            if not isinstance(period, str) or period not in qty_PERIODS or period in by_period or (not slot_id) or (slot_id in ids) or (type(slot.get('askCount')) is not bool):
                raise ValueError('活动时段缺少编号、可选状态，或出现重复时段。')
            ids.add(slot_id)
            slot_keys.add((index, period))
            by_period[period] = slot
        days.append({'dayIndex': index, 'localDate': day.get('localDate'), 'slots': [by_period[p] for p in qty_PERIODS if p in by_period]})
    days.sort(key=lambda day: day['dayIndex'])
    return (days, slot_keys)

def qty_updates(data, key, slot_keys, questions):
    rows = data.get(key, [])
    if not isinstance(rows, list):
        questions.append('请按「上午 1 个、下午 2 个」或「第 2 天上午 1 个」再说明一次。')
        return {}
    result = {}
    for row in rows:
        if not isinstance(row, dict):
            questions.append('请说明想安排景点的是上午、下午还是晚上？')
            continue
        period = (qty_clean_text(row.get('period')) or '').upper()
        if period not in qty_PERIODS:
            questions.append('这条要求适用于上午、下午还是晚上？')
            continue
        index = qty_integer(row.get('dayIndex')) if key == 'overrides' else None
        if key == 'overrides' and (index, period) not in slot_keys:
            questions.append(f'你说的{qty_PERIODS[period]}是哪一天？请用行程中的第几天说明。')
            continue
        fields = result.setdefault((index, period), {})
        raw = row.get('requestedCount')
        patch = {'areaPreference': qty_clean_text(row.get('areaPreference')), 'themePreference': qty_clean_text(row.get('themePreference'))}
        if raw is not None and (not isinstance(raw, str) or qty_clean_text(raw) is not None):
            patch['requestedCount'] = qty_integer(raw, count=True)
            if patch['requestedCount'] is None:
                questions.append(f'{qty_label(index, period)}想去几个景点？请给一个整数，不安排就填 0。')
        for field, value in patch.items():
            if value is None:
                continue
            if field in fields and fields[field] != value:
                what = {'requestedCount': '去几个景点', 'areaPreference': '想在哪个片区', 'themePreference': '想做哪类活动'}[field]
                questions.append(f'{qty_label(index, period)}的两条要求不同，请确认{what}？')
            else:
                fields[field] = value
    return result

def qty_merge_maps(old, new):
    for key, patch in new.items():
        old.setdefault(key, {}).update(patch)
    return old

def qty_records(data):
    rows = []
    for (index, period), fields in sorted(data.items(), key=lambda pair: (pair[0][0] or 0, list(qty_PERIODS).index(pair[0][1]))):
        if not fields:
            continue
        row = {'period': period, **{field: fields.get(field) for field in qty_FIELDS}}
        if index is not None:
            row['dayIndex'] = index
        rows.append(row)
    return rows

def qty_resolve(days, defaults, overrides):
    result, missing, conflicts, conflict_questions = ([], [], [], [])
    available_periods = {slot['period'] for day in days for slot in day['slots'] if slot['askCount']}
    for period in qty_PERIODS:
        count = defaults.get((None, period), {}).get('requestedCount')
        if count and period not in available_periods:
            reason = f'目前各天的{qty_PERIODS[period]}都没有可选时段。'
            conflicts.append({'dayIndex': None, 'period': period, 'slotId': None, 'requestedCount': count, 'reason': reason})
            conflict_questions.append(f'{reason}想把原定的 {count} 个景点改到哪一段，还是取消？')
    for day in days:
        index = day['dayIndex']
        slots = []
        for slot in day['slots']:
            period, allowed = (slot['period'], slot['askCount'])
            values = dict(defaults.get((None, period), {})) if allowed else {}
            values.update(overrides.get((index, period), {}))
            count = values.get('requestedCount')
            pointer = {'dayIndex': index, 'period': period, 'slotId': slot['slotId']}
            if not allowed:
                status = 'blocked'
                if count:
                    status = 'conflict'
                    why = '要留给返程' if slot.get('availabilityStatus') == 'closed_for_return' else '当前作息没有预留活动时间'
                    reason = f'{qty_label(index, period)}{why}。'
                    conflicts.append({**pointer, 'requestedCount': count, 'reason': reason})
                    conflict_questions.append(f'{reason}原本想去的 {count} 个景点，改到哪一段，还是取消？')
            elif count is None:
                status = 'missing_count'
                missing.append(pointer)
            elif count == 0:
                status = 'skip'
            else:
                status = 'requested'
            slots.append({**slot, **{field: values.get(field) for field in qty_FIELDS}, 'targetStatus': status, 'includeInRecommendation': status == 'requested'})
        result.append({**day, 'slots': slots})
    return (result, missing, conflicts, conflict_questions)

def qty_day_summary(day):
    parts = []
    for slot in day['slots']:
        period = qty_PERIODS[slot['period']]
        count = slot['requestedCount']
        status = slot['targetStatus']
        if status == 'conflict':
            why = '与返程冲突' if slot.get('availabilityStatus') == 'closed_for_return' else '当前无活动窗口'
            parts.append(f'{period}想去 {count} 个（{why}）')
        elif status == 'blocked':
            if slot.get('availabilityStatus') == 'closed_for_return':
                parts.append(f'{period}留给返程')
        elif status == 'missing_count':
            parts.append(f'{period}数量待填')
        elif status == 'skip':
            parts.append(f'{period}不安排')
        else:
            tags = [qty_visible_text(slot[key], 38) for key in ('areaPreference', 'themePreference') if slot[key]]
            if slot.get('availabilityStatus') == 'pending_transport':
                tags.append('待交通确认')
            suffix = f"（{'，'.join(tags)}）" if tags else ''
            parts.append(f'{period}想去 {count} 个{suffix}')
    return f"第 {day['dayIndex']} 天：" + ('；'.join(parts) if parts else '没有可选时段') + '。'

def qty_finish(payload, message):
    return {'slotTargetsJson': json.dumps(payload, ensure_ascii=False), 'targetsText': message, 'targetsStatus': payload['status']}

async def qty_main(args):
    plan = qty_read_object(qty_get_param(args, 'daySlotsJson'), ('days',), ('daySlotsJson',))
    try:
        days, slot_keys = qty_plan_days(plan)
        if not any((slot['askCount'] for day in days for slot in day['slots'])):
            raise ValueError('当前没有可选择的活动时段，请先检查或修改作息。')
    except ValueError as error:
        return qty_finish({'status': 'invalid_input', 'days': [], 'errors': [str(error)]}, str(error))
    raw = qty_get_param(args, 'targetsRaw')
    if raw is None or raw == '':
        raw = qty_get_param(args, 'finalContent') or qty_get_param(args, 'output')
    data = qty_read_object(raw, ('defaults', 'overrides', 'questions', 'pacePreference'), ('finalContent', 'output', 'slotTargetsJson'))
    if data is None:
        message = '这次没能整理出数量。请按「上午 1 个、下午 2 个、晚上不安排」这样的方式再说一次。'
        return qty_finish({'status': 'invalid_input', 'days': [], 'errors': [message]}, message)
    previous = qty_read_object(qty_get_param(args, 'previousTargetsJson'), ('defaults', 'overrides'), ('slotTargetsJson',)) or {}
    if previous.get('selectedDestination') and previous['selectedDestination'] != plan.get('selectedDestination'):
        previous = {}
    code_questions = []
    defaults = qty_merge_maps(qty_updates(previous, 'defaults', slot_keys, []), qty_updates(data, 'defaults', slot_keys, code_questions))
    overrides = qty_merge_maps(qty_updates(previous, 'overrides', slot_keys, []), qty_updates(data, 'overrides', slot_keys, code_questions))
    pace = qty_clean_text(data.get('pacePreference')) or qty_clean_text(previous.get('pacePreference'))
    days, missing, conflicts, conflict_questions = qty_resolve(days, defaults, overrides)
    model_questions = data.get('questions', [])
    if isinstance(model_questions, str):
        model_questions = [model_questions]
    model_questions = [qty_visible_text(item) for item in model_questions if qty_clean_text(item)] if isinstance(model_questions, list) else []
    candidates = conflict_questions + code_questions + model_questions
    if missing:
        locations = '、'.join((qty_label(row['dayIndex'], row['period']) for row in missing[:5]))
        more = f'等 {len(missing)} 段' if len(missing) > 5 else ''
        candidates.append(f'{locations}{more}还没填写数量。每段想去几个？不安排可填 0。')
    questions = list(dict.fromkeys(candidates))[:2]
    recommendable = any((slot['includeInRecommendation'] for day in days for slot in day['slots']))
    status = 'need_input' if questions else 'ready' if recommendable else 'no_spots_requested'
    lines = ['已记录各时段想去的景点数量：', *(qty_day_summary(day) for day in days[:6])]
    if len(days) > 6:
        lines.append(f'另 {len(days) - 6} 天的设置也已保留。')
    if pace:
        lines.append(f'安排偏好：{qty_visible_text(pace)}。')
    if questions:
        lines += ['', *questions]
    elif status == 'no_spots_requested':
        lines += ['', '这些时段都不安排景点，可以保留给交通和休息。']
    return qty_finish({'schemaVersion': 'slot-targets-v1', 'status': status, 'selectedDestination': plan.get('selectedDestination'), 'tripDays': plan.get('tripDays') or len(days), 'days': days, 'defaults': qty_records(defaults), 'overrides': qty_records(overrides), 'pacePreference': pace, 'missingSlots': missing, 'conflicts': conflicts, 'questions': questions}, '\n'.join(lines))

chk_PERIODS = {'AM': '上午', 'PM': '下午', 'EVENING': '晚上'}

chk_PROTECTED = {'breakfast': '早餐', 'lunch': '午餐', 'rest': '午休', 'dinner': '晚餐', 'sleep': '住宿休息'}

chk_PAIR_RE = re.compile('(D\\d{2}-(?:AM|PM|EVENING))[|·]([SM][A-F0-9]{10})', re.I)

chk_CONFIRM = '确认每日景点'

chk_ADJUST = '调整景点安排'

chk_STOP = '保留草案并结束'

def chk_param(args, key):
    params = getattr(args, 'params', args)
    if isinstance(params, dict) and isinstance(params.get('params'), dict):
        params = params['params']
    return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

def chk_dump(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':'))

def chk_text(data, limit=140):
    return re.sub('\\s+', ' ', data).strip()[:limit] if isinstance(data, str) else ''

def chk_decoded(data):
    for _ in range(4):
        if not isinstance(data, str):
            break
        raw = data.strip().lstrip('\ufeff')
        match = re.fullmatch('\\x60{3}(?:json)?\\s*(.*?)\\s*\\x60{3}', raw, flags=re.I | re.S)
        try:
            data = json.loads(match[1] if match else raw)
        except (ValueError, TypeError):
            break
    return data

def chk_obj(raw, marker):
    data = chk_decoded(raw)
    for _ in range(4):
        if not isinstance(data, dict) or marker in data:
            break
        nested = next((data.get(key) for key in ('output', 'finalContent', 'data', 'result') if data.get(key)), None)
        if nested is None:
            break
        data = chk_decoded(nested)
    return data if isinstance(data, dict) else {}

def chk_list_value(data):
    return data if isinstance(data, list) else []

def chk_label(day, slot):
    return f"第 {day['dayIndex']} 天{chk_PERIODS.get(slot.get('period'), '')}"

def chk_minute(raw):
    match = re.fullmatch('([01]\\d|2[0-3]):([0-5]\\d)', chk_text(raw, 15))
    return int(match[1]) * 60 + int(match[2]) if match else None

def chk_span(start, end):
    a, b = (chk_minute(start), chk_minute(end))
    return (a, b) if a is not None and b is not None and (a < b) else None

def chk_overlap(a, b):
    return a and b and (a[0] < b[1]) and (b[0] < a[1])

def chk_slot_map(targets):
    return {slot['slotId']: (day, slot) for day in chk_list_value(targets.get('days')) if isinstance(day, dict) and type(day.get('dayIndex')) is int for slot in chk_list_value(day.get('slots')) if isinstance(slot, dict) and isinstance(slot.get('slotId'), str)}

def chk_selectable(slot):
    count = slot.get('requestedCount')
    return slot.get('includeInRecommendation') is True and type(count) is int and (count > 0) and (slot.get('askCount') is not False) and (slot.get('availabilityStatus') != 'closed_for_return')

def chk_questions(data):
    return [chk_text(item) for item in chk_list_value(data.get('questions')) if chk_text(item)][:2]

def chk_find_pairs(raw):
    result = []
    unknown = []

    def walk(value, depth=0):
        if depth > 6:
            return
        value = chk_decoded(value)
        if isinstance(value, list):
            for item in value[:80]:
                walk(item, depth + 1)
        elif isinstance(value, dict):
            for key in ('USER_INTERRUPTER_INPUT', 'selected', 'values', 'answer', 'value', 'text'):
                if value.get(key) not in (None, '', []):
                    walk(value[key], depth + 1)
                    break
            else:
                unknown.append('无法识别的按钮数据')
        elif isinstance(value, str):
            matches = [(m[1].upper(), m[2].upper()) for m in chk_PAIR_RE.finditer(value)]
            result.extend(matches)
            if value.strip() and (not matches):
                unknown.append('无法识别的按钮文本')
    walk(raw)
    return (list(dict.fromkeys(result)), unknown)

def chk_selected_item(spot, slot_id, origin, start=None, end=None):
    return {'slotId': slot_id, 'spotId': spot['spotId'], 'name': spot['name'], 'area': spot.get('area'), 'address': spot.get('address'), 'activity': spot.get('activity'), 'suggestedMinutes': spot.get('suggestedMinutes'), 'sourceUrls': chk_list_value(spot.get('sourceUrls')), 'closedDates': chk_list_value(spot.get('closedDates')), 'origin': origin, 'fixedStart': start, 'fixedEnd': end}

def chk_add_manual(raw, slots, spots, city):
    slot_id = chk_text(raw.get('slotId'), 22).upper()
    name = chk_text(raw.get('name'), 65)
    if slot_id not in slots or not name:
        return (None, '请说明场馆名称、哪一天和哪个时段。')
    day, slot = slots[slot_id]
    if not chk_selectable(slot):
        return (None, f'{chk_label(day, slot)}已留空或不可安排，请选择另一时段。')
    start, end = (chk_text(raw.get('fixedStart'), 12), chk_text(raw.get('fixedEnd'), 12))
    if (start or end) and (not chk_span(start, end)):
        return (None, f'请补全「{name}」的固定场次起止时间，或说明时间尚未确定。')
    explicit_id = chk_text(raw.get('spotId'), 16).upper()
    if explicit_id:
        spot = spots.get(explicit_id)
        if spot is None or chk_text(spot.get('name'), 65) != name:
            return (None, f'没有在本轮目录中找到「{name}」对应的编号。')
    else:
        matches = [spot for spot in spots.values() if chk_text(spot.get('name'), 65).casefold() == name.casefold()]
        if len(matches) > 1:
            return (None, f'「{name}」有多个同名地点，请指明分馆或使用候选按钮。')
        spot = matches[0] if matches else None
    if spot is None:
        token = (city + '\x1f' + name).casefold()
        spot = {'spotId': 'M' + hashlib.sha256(token.encode()).hexdigest()[:10].upper(), 'name': name}
    return (chk_selected_item(spot, slot_id, 'manual', start or None, end or None), '')

def chk_missing(message, review_data=None):
    return {'reviewJson': chk_dump(dict(review_data, checkStatus='need_input') if review_data else {}), 'checkStatus': 'need_input', 'checkText': message, 'decisionOptions': [{'text': chk_ADJUST}, {'text': chk_STOP}] if review_data else []}

def chk_check(items, slots, day_plan, city, revision):
    by_day, by_slot, by_spot = ({}, {}, {})
    hard, pending, suggestions, lines = ([], [], [], [])
    for item in items:
        day, slot = slots[item['slotId']]
        day_id = day['dayIndex']
        point = chk_label(day, slot)
        by_slot.setdefault(item['slotId'], []).append(item)
        by_day.setdefault(day_id, []).append(item)
        by_spot.setdefault(item['spotId'], set()).add(day_id)
        fixed = chk_span(item.get('fixedStart'), item.get('fixedEnd'))
        if not chk_selectable(slot):
            hard.append(f"{point}已留空或不可安排：{item['name']}。")
        if slot.get('availabilityStatus') == 'pending_transport':
            pending.append(f'{point}实际到达、离开及接驳窗口待交通确认。')
        if item['origin'] == 'manual' and (not item['sourceUrls']):
            pending.append(f"{item['name']}是手填景点，地址、预约和开放待核实。")
        else:
            pending.append(f"{item['name']}当日开放和团体接待待核实。")
        closed = next((row for row in chk_list_value(item.get('closedDates')) if isinstance(row, dict) and row.get('date') == day.get('localDate') and row.get('sourceUrl')), None)
        if closed:
            hard.append(f"{point}「{item['name']}」官方公告已注明 {closed['date']} 闭馆：{closed['sourceUrl']}")
        if fixed:
            protected = []
            for row in chk_list_value(day.get('protectedWindows')):
                if not isinstance(row, dict):
                    continue
                window = chk_span(row.get('start'), row.get('end'))
                if chk_overlap(fixed, window):
                    protected.append(chk_PROTECTED.get(row.get('type'), '保护时间'))
            for blocked in protected:
                hard.append(f"{point}「{item['name']}」的固定场次与{blocked}重叠。")
            window = chk_span(slot.get('start'), slot.get('end'))
            if window and (fixed[0] < window[0] or fixed[1] > window[1]):
                hard.append(f"{point}「{item['name']}」固定场次超出已确认时段。")
            known = chk_span(slot.get('availableStart'), slot.get('availableEnd'))
            if known and (fixed[0] < known[0] or fixed[1] > known[1]):
                hard.append(f"{point}「{item['name']}」固定场次超出已核实的活动窗口。")
    for day_index, chosen in by_day.items():
        fixed = [(chk_span(item.get('fixedStart'), item.get('fixedEnd')), item['name']) for item in chosen]
        for i, (a, name_a) in enumerate(fixed):
            for b, name_b in fixed[i + 1:]:
                if chk_overlap(a, b):
                    hard.append(f'第 {day_index} 天「{name_a}」与「{name_b}」的固定场次重叠。')
        if len({item['spotId'] for item in chosen}) > 1:
            pending.append(f'第 {day_index} 天场馆之间的接驳方式和时间待核实。')
    for item in items:
        if len(by_spot[item['spotId']]) > 1:
            pending.append(f"「{item['name']}」跨天重复选择，请核对是不是不同活动。")
    for day, slot in slots.values():
        chosen = by_slot.get(slot['slotId'], [])
        if not chk_selectable(slot) and (not chosen):
            continue
        want = slot.get('requestedCount')
        point = chk_label(day, slot)
        if type(want) is int and len(chosen) > want:
            hard.append(f'{point}选了 {len(chosen)} 个，超过已确认的 {want} 个；请减少选择或先修改数量。')
        elif type(want) is int and len(chosen) < want:
            suggestions.append(f'{point}还有 {want - len(chosen)} 个名额，可补选，也可保留空档。')
        rendered = [item['name'] + (f"（{item['fixedStart']}–{item['fixedEnd']}）" if item.get('fixedStart') else '') for item in chosen]
        lines.append(f"{point}：{'、'.join(rendered) or '暂未选择'}。")
    hard = list(dict.fromkeys(hard))
    pending = list(dict.fromkeys(pending))
    status = 'conflict' if hard else 'needs_verification' if pending else 'clear_on_known_data'
    if not items:
        status = 'need_input'
        suggestions.insert(0, '本轮还没选景点，请先添加至少一个。')
    check_text = [f'{city}每日景点草案（第 {revision} 版）', *lines]
    if hard:
        check_text.extend(['', '确定冲突：', *hard, '可换场次、移到其他活动时段或减少选择，再复检。'])
    if pending:
        check_text.extend(['', '待核实：', *pending[:12]])
        if len(pending) > 12:
            check_text.append(f'另有 {len(pending) - 12} 条保存在草案里。')
    if suggestions:
        check_text.extend(['', *suggestions[:8]])
    data = {'schemaVersion': 'spot-review-v1', 'selectedDestination': city, 'revision': revision, 'checkStatus': status, 'conflicts': hard, 'pendingChecks': pending, 'suggestions': suggestions, 'selectedSpots': items, 'dayPlans': day_plan}
    options = [chk_CONFIRM] if status in ('needs_verification', 'clear_on_known_data') else []
    options.extend((chk_ADJUST, chk_STOP))
    return {'reviewJson': chk_dump(data), 'checkStatus': status, 'checkText': '\n'.join(check_text), 'decisionOptions': [{'text': chk_label} for chk_label in options]}

def chk_review(args, revise=False):
    targets = chk_obj(chk_param(args, 'slotTargetsJson'), 'days')
    actual = chk_obj(chk_param(args, 'daySlotsJson'), 'days')
    raw_days = {row.get('dayIndex'): row for row in chk_list_value(actual.get('days')) if isinstance(row, dict)}
    days = []
    for target_day in chk_list_value(targets.get('days')):
        if not isinstance(target_day, dict):
            continue
        actual_day = raw_days.get(target_day.get('dayIndex'))
        if actual_day is None or not isinstance(actual_day.get('protectedWindows'), list):
            return chk_missing('没有收到已确认的用餐和休息窗口，暂不能复检。')
        days.append(dict(target_day, protectedWindows=actual_day['protectedWindows'], overnightWindow=actual_day.get('overnightWindow')))
    slots = chk_slot_map({'days': days})
    if targets.get('status') != 'ready' or not slots:
        return chk_missing('没有收到已确认的分时段目标，请先填写数量。')
    catalog = chk_obj(chk_param(args, 'catalogJson'), 'spots')
    city = chk_text(targets.get('selectedDestination') or catalog.get('selectedDestination'), 30)
    spots = {item['spotId']: item for item in chk_list_value(catalog.get('spots')) if isinstance(item, dict) and item.get('spotId') and item.get('name')}
    slot_options = catalog.get('slotOptions')
    if not isinstance(slot_options, dict):
        slot_options = {}
    items, revision = ([], 1)
    if revise:
        old = chk_obj(chk_param(args, 'previousReviewJson'), 'selectedSpots')
        raw = chk_obj(chk_param(args, 'revisionRaw'), 'changes')
        if old.get('selectedDestination') != city or not isinstance(old.get('selectedSpots'), list):
            return chk_missing('没有找到本次景点草案，请重新选择。')
        if chk_questions(raw):
            return chk_missing('\n'.join(chk_questions(raw)), old)
        changes = chk_list_value(raw.get('changes'))
        if not changes:
            return chk_missing('请说清楚要增加、删除、移动或调整哪个场馆。', old)
        items = [dict(item) for item in old['selectedSpots'] if isinstance(item, dict) and item.get('slotId') in slots]
        for change in changes[:20]:
            if not isinstance(change, dict):
                return chk_missing('修改内容无效，请再说一次。', old)
            action = change.get('op')
            if action == 'add':
                new_item, error = chk_add_manual(change, slots, spots, city)
                if error:
                    return chk_missing(error, old)
                items.append(new_item)
                continue
            from_slot = chk_text(change.get('slotId'), 24).upper()
            spot_id = chk_text(change.get('spotId'), 16).upper()
            matched = [item for item in items if item.get('slotId') == from_slot and item.get('spotId') == spot_id]
            if len(matched) != 1:
                return chk_missing('没有唯一匹配到要修改的景点，请给出具体日期、时段和场馆。', old)
            item = matched[0]
            if action == 'remove':
                items.remove(item)
            elif action == 'move':
                to = chk_text(change.get('toSlotId'), 24).upper()
                if to not in slots or not chk_selectable(slots[to][1]):
                    return chk_missing('目标时段不可安排，请换一个时段。', old)
                if item.get('fixedStart'):
                    if change.get('clearFixedTime') is not True:
                        return chk_missing(f"「{item['name']}」有固定场次。请明确是保留场次，还是取消原场次后移动。", old)
                    item['fixedStart'] = item['fixedEnd'] = None
                item['slotId'] = to
            elif action == 'set_time':
                start, end = (chk_text(change.get('fixedStart'), 12), chk_text(change.get('fixedEnd'), 12))
                if (start or end) and (not chk_span(start, end)):
                    return chk_missing('固定场次需要有效的起止时间。', old)
                if not start and change.get('clearFixedTime') is not True:
                    return chk_missing('请明确新的固定场次，或明确取消固定时间。', old)
                item['fixedStart'], item['fixedEnd'] = (start or None, end or None)
            else:
                return chk_missing('没有识别到可应用的修改。', old)
        revision = (old['revision'] if type(old.get('revision')) is int else 1) + 1
    else:
        mode = chk_text(chk_param(args, 'choiceMode'))
        if mode == '自己多选':
            pairs, unknown = chk_find_pairs(chk_param(args, 'selectedRaw'))
            if not pairs or unknown:
                return chk_missing('没有收到有效的勾选。请重新选择，并点提交。')
            for key, spot_id in pairs:
                if key not in slots or not chk_selectable(slots[key][1]) or spot_id not in spots or (spot_id not in chk_list_value(slot_options.get(key))):
                    return chk_missing('有选项不属于本轮候选，请重新选择。')
                items.append(chk_selected_item(spots[spot_id], key, 'multi'))
        elif mode == '按目标帮我选':
            used = set()
            for key, (_, slot) in slots.items():
                if not chk_selectable(slot):
                    continue
                ranked = chk_list_value(slot_options.get(key))
                choices = [sid for sid in ranked if isinstance(sid, str) and sid in spots and (sid not in used)][:slot['requestedCount']]
                for sid in choices:
                    items.append(chk_selected_item(spots[sid], key, 'suggested'))
                    used.add(sid)
        elif mode == '自己填写':
            raw = chk_obj(chk_param(args, 'manualRaw'), 'items')
            if chk_questions(raw):
                return chk_missing('\n'.join(chk_questions(raw)))
            for row in chk_list_value(raw.get('items'))[:40]:
                if not isinstance(row, dict):
                    return chk_missing('请按「第 2 天上午想去某场馆」的形式填写。')
                item, error = chk_add_manual(row, slots, spots, city)
                if error:
                    return chk_missing(error)
                items.append(item)
        else:
            return chk_missing('请先选择自己多选、按目标帮选或手动填写。')
    distinct = {}
    for item in items:
        key = (item['slotId'], item['spotId'])
        other = distinct.get(key)
        if other and (item.get('fixedStart'), item.get('fixedEnd')) != (other.get('fixedStart'), other.get('fixedEnd')):
            return chk_missing(f"「{item['name']}」有两个不同的固定时间，请明确保留哪一个。")
        distinct[key] = item
    return chk_check(list(distinct.values()), slots, days, city, revision)

def chk_confirm(args):
    result = chk_obj(chk_param(args, 'reviewJson'), 'selectedSpots')
    choice = chk_text(chk_param(args, 'decision'))
    status = result.get('checkStatus')
    if choice != chk_CONFIRM or status not in ('needs_verification', 'clear_on_known_data') or result.get('conflicts'):
        return {'spotSelectionJson': '', 'selectionText': '本轮尚未确认景点，请先完成选择并解决冲突。', 'handoffStatus': 'not_confirmed'}
    items = chk_list_value(result.get('selectedSpots'))
    if not items:
        return {'spotSelectionJson': '', 'selectionText': '本轮没有选择景点。', 'handoffStatus': 'not_confirmed'}
    demand = chk_obj(chk_param(args, 'demandJson'), 'conditions')
    routine = chk_obj(chk_param(args, 'confirmedRoutineJson'), 'protectedWindows')
    if routine.get('confirmed') is not True or demand.get('selectedDestination') != result.get('selectedDestination'):
        return {'spotSelectionJson': '', 'selectionText': '缺少本次已确认作息或同一城市的需求，暂不能交接。', 'handoffStatus': 'not_confirmed'}
    by_slot = {}
    for item in items:
        by_slot.setdefault(item['slotId'], []).append(item['spotId'])
    days = []
    for row in chk_list_value(result.get('dayPlans')):
        row = dict(row)
        row['slots'] = [dict(slot, selectedSpotIds=by_slot.get(slot['slotId'], []), selectedCount=len(by_slot.get(slot['slotId'], []))) for slot in chk_list_value(row.get('slots'))]
        days.append(row)
    payload = {'schemaVersion': 'spot-selection-v2', 'selectedDestination': result.get('selectedDestination'), 'studyDirection': demand.get('studyDirection'), 'conditions': demand.get('conditions'), 'routine': routine, 'dayPlans': days, 'selectedSpots': items, 'selectionConfirmed': True, 'revision': result.get('revision'), 'checkStatus': status, 'conflicts': [], 'pendingChecks': chk_list_value(result.get('pendingChecks'))}
    lines = [f"已确认{result.get('selectedDestination', '')}景点意向："]
    for day in days:
        for slot in chk_list_value(day.get('slots')):
            names = [item['name'] for item in items if item['slotId'] == slot['slotId']]
            if names:
                lines.append(f"{chk_label(day, slot)}：{'、'.join(names)}")
    if payload['pendingChecks']:
        lines.extend(['', '待核实：', *payload['pendingChecks'][:10]])
    lines.append('这份清单供交通和路线排程复核。')
    return {'spotSelectionJson': chk_dump(payload), 'selectionText': '\n'.join(lines), 'handoffStatus': 'ready'}

async def chk_main(args):
    action = chk_param(args, 'action')
    if action in ('review', 'revise'):
        return chk_review(args, action == 'revise')
    if action == 'confirm':
        return chk_confirm(args)
    raise ValueError('选择与复检：请把 action 配为 review、revise 或 confirm。')


def spot_result(status, message, day_slots="", handoff=""):
    return {"status": status, "spotText": message, "daySlotsJson": day_slots, "spotSelectionJson": handoff}


def spot_demo_routine():
    return {
        "protectedWindows": [
            {"type": "breakfast", "start": "07:30", "end": "08:30"},
            {"type": "lunch", "start": "11:30", "end": "12:30"},
            {"type": "rest", "start": "12:30", "end": "13:30"},
            {"type": "dinner", "start": "17:30", "end": "19:00"},
            {"type": "sleep", "start": "21:30", "end": "07:00", "endDayOffset": 1},
        ],
        "proposedActivityWindows": [
            {"period": "AM", "start": "08:30", "end": "11:30"},
            {"period": "PM", "start": "13:30", "end": "17:30"},
            {"period": "EVENING", "start": "19:00", "end": "21:00", "optional": True},
        ],
    }


async def main(args: Args) -> Output:
    data = chk_decoded(chk_param(args, "handoffJson"))
    if not isinstance(data, dict):
        return spot_result("invalid_input", "请传入一份合法的景点筛选 JSON。")
    selection = chk_decoded(data.get("selectionJson")) if "selectionJson" in data else data
    if not isinstance(selection, dict):
        return spot_result("invalid_input", "没有读到出行需求与目的地。")
    demand_out = await dem_main({"selectionJson": selection})
    if demand_out["requirementStatus"] != "ready":
        return spot_result("need_input", demand_out["questionText"])
    if "routine" not in data and data.get("useExampleRoutine") is not True:
        return spot_result("need_routine", "请提供确认的作息；测试可使用示例作息。")
    routine = data.get("routine", spot_demo_routine())
    if data.get("routineConfirmed") is not True:
        return spot_result("need_routine_confirmation", "请先确认作息。")
    routine_out = await rtn_main({"demandJson": demand_out["demandJson"], "routineRaw": routine})
    if routine_out["routineStatus"] != "ready":
        return spot_result(routine_out["routineStatus"], routine_out["routineText"])
    day_out = await dys_main({"demandJson": demand_out["demandJson"], "routineJson": routine_out["routineJson"]})
    day_slots = day_out["daySlotsJson"]
    if day_out["slotsStatus"] != "ready":
        return spot_result(day_out["slotsStatus"], day_out["slotQuestionText"], day_slots)
    if "targets" not in data:
        return spot_result("need_targets", day_out["slotQuestionText"], day_slots)
    goal_out = await qty_main({"daySlotsJson": day_slots, "targetsRaw": data["targets"]})
    if goal_out["targetsStatus"] != "ready":
        return spot_result(goal_out["targetsStatus"], goal_out["targetsText"], day_slots)
    preselected = data.get("preselected", [])
    manual = data.get("manualItems", [])
    if not isinstance(preselected, list) or not isinstance(manual, list) or len(preselected) + len(manual) > 40:
        return spot_result("invalid_selection", "景点清单应为数组，一次最多处理 40 项。", day_slots)
    if not (preselected or manual):
        return spot_result("need_selection", "请提供预选或手填场馆，以及每个场馆的时段。", day_slots)
    catalog = chk_decoded(data.get("catalogJson", {}))
    if not isinstance(catalog, dict):
        return spot_result("invalid_catalog", "没有读到有效的候选目录。", day_slots)
    catalog_city = catalog.get("selectedDestination")
    destination = json.loads(demand_out["demandJson"])["selectedDestination"]
    if preselected and catalog_city != destination:
        return spot_result("invalid_catalog", "预选场馆需要绑定同一城市的候选目录。", day_slots)
    if catalog_city and catalog_city != destination:
        catalog = {}
    # Only a previously prepared catalog may provide evidence; hand typed rows do not.
    base = {"slotTargetsJson": goal_out["slotTargetsJson"], "daySlotsJson": day_slots, "catalogJson": catalog}
    if preselected:
        pairs = []
        for row in preselected:
            if not isinstance(row, dict):
                return spot_result("invalid_selection", "预选场馆缺少有效的时段或候选编号。", day_slots)
            slot, spot = row.get("slotId"), row.get("spotId")
            if not isinstance(slot, str) or not re.fullmatch(r"D[0-9]{2}-(?:AM|PM|EVENING)", slot) or not isinstance(spot, str) or not re.fullmatch(r"S[0-9A-F]{10}", spot):
                return spot_result("invalid_selection", "预选场馆缺少有效的时段或候选编号。", day_slots)
            pairs.append(f"[{slot}|{spot}]")
        review_out = await chk_main(dict(base, action="review", choiceMode="自己多选", selectedRaw=pairs))
        if manual and review_out["checkStatus"] in ("needs_verification", "clear_on_known_data", "conflict"):
            if len(manual) > 20 or any(not isinstance(row, dict) for row in manual):
                return spot_result("invalid_selection", "同时提供预选时，一次最多追加 20 项手填场馆。", day_slots)
            review_out = await chk_main(dict(base, action="revise", previousReviewJson=review_out["reviewJson"],
                                            revisionRaw={"changes": [dict(row, op="add") for row in manual]}))
    else:
        review_out = await chk_main(dict(base, action="review", choiceMode="自己填写", manualRaw={"items": manual}))
    if review_out["checkStatus"] not in ("needs_verification", "clear_on_known_data"):
        return spot_result(review_out["checkStatus"], review_out["checkText"], day_slots)
    if data.get("selectionConfirmed") is not True:
        return spot_result("need_selection_confirmation", review_out["checkText"] + "\n\n请确认每日景点后再交接。", day_slots)
    handoff_out = await chk_main({
        "action": "confirm",
        "reviewJson": review_out["reviewJson"],
        "decision": "确认每日景点",
        "demandJson": demand_out["demandJson"],
        "confirmedRoutineJson": day_out["confirmedRoutineJson"],
    })
    return spot_result(handoff_out["handoffStatus"], handoff_out["selectionText"], day_slots, handoff_out["spotSelectionJson"])
