# -*- coding: utf-8 -*-
"""棋盘定义：40 格中国城市版大富翁"""

GROUP_COLORS = {
    "brown":     "#8d6e63",
    "lightblue": "#7ec8e3",
    "pink":      "#e0568e",
    "orange":    "#f39c12",
    "red":       "#e74c3c",
    "yellow":    "#f7d154",
    "green":     "#27ae60",
    "darkblue":  "#2c5aa0",
}

HOUSE_COST = {
    "brown": 500, "lightblue": 500,
    "pink": 1000, "orange": 1000,
    "red": 1500, "yellow": 1500,
    "green": 2000, "darkblue": 2000,
}

# rent: [基础, 1房, 2房, 3房, 4房, 酒店]
TILES = [
    {"id": 0,  "type": "go",       "name": "起点"},
    {"id": 1,  "type": "prop",     "name": "兰州",  "group": "brown",     "price": 600,  "rent": [20, 100, 300, 900, 1600, 2500]},
    {"id": 2,  "type": "fate",     "name": "命运"},
    {"id": 3,  "type": "prop",     "name": "贵阳",  "group": "brown",     "price": 600,  "rent": [40, 200, 600, 1800, 3200, 4500]},
    {"id": 4,  "type": "tax",      "name": "所得税", "amount": 2000},
    {"id": 5,  "type": "rail",     "name": "火车站", "price": 2000},
    {"id": 6,  "type": "prop",     "name": "哈尔滨", "group": "lightblue", "price": 1000, "rent": [60, 300, 900, 2700, 4000, 5500]},
    {"id": 7,  "type": "chance",   "name": "机会"},
    {"id": 8,  "type": "prop",     "name": "大连",  "group": "lightblue", "price": 1000, "rent": [60, 300, 900, 2700, 4000, 5500]},
    {"id": 9,  "type": "prop",     "name": "长春",  "group": "lightblue", "price": 1200, "rent": [80, 400, 1000, 3000, 4500, 6000]},
    {"id": 10, "type": "jail",     "name": "监狱"},
    {"id": 11, "type": "prop",     "name": "郑州",  "group": "pink",      "price": 1400, "rent": [100, 500, 1500, 4500, 6250, 7500]},
    {"id": 12, "type": "util",     "name": "电力公司", "price": 1500},
    {"id": 13, "type": "prop",     "name": "长沙",  "group": "pink",      "price": 1400, "rent": [100, 500, 1500, 4500, 6250, 7500]},
    {"id": 14, "type": "prop",     "name": "武汉",  "group": "pink",      "price": 1600, "rent": [120, 600, 1800, 5000, 7000, 9000]},
    {"id": 15, "type": "rail",     "name": "汽车站", "price": 2000},
    {"id": 16, "type": "prop",     "name": "沈阳",  "group": "orange",    "price": 1800, "rent": [140, 700, 2000, 5500, 7500, 9500]},
    {"id": 17, "type": "fate",     "name": "命运"},
    {"id": 18, "type": "prop",     "name": "青岛",  "group": "orange",    "price": 1800, "rent": [140, 700, 2000, 5500, 7500, 9500]},
    {"id": 19, "type": "prop",     "name": "西安",  "group": "orange",    "price": 2000, "rent": [160, 800, 2200, 6000, 8000, 10000]},
    {"id": 20, "type": "parking",  "name": "免费停车"},
    {"id": 21, "type": "prop",     "name": "重庆",  "group": "red",       "price": 2200, "rent": [180, 900, 2500, 7000, 8750, 10500]},
    {"id": 22, "type": "chance",   "name": "机会"},
    {"id": 23, "type": "prop",     "name": "成都",  "group": "red",       "price": 2200, "rent": [180, 900, 2500, 7000, 8750, 10500]},
    {"id": 24, "type": "prop",     "name": "天津",  "group": "red",       "price": 2400, "rent": [200, 1000, 3000, 7500, 9250, 11000]},
    {"id": 25, "type": "rail",     "name": "高铁站", "price": 2000},
    {"id": 26, "type": "prop",     "name": "南京",  "group": "yellow",    "price": 2600, "rent": [220, 1100, 3300, 8000, 9750, 11500]},
    {"id": 27, "type": "prop",     "name": "杭州",  "group": "yellow",    "price": 2600, "rent": [220, 1100, 3300, 8000, 9750, 11500]},
    {"id": 28, "type": "util",     "name": "自来水公司", "price": 1500},
    {"id": 29, "type": "prop",     "name": "苏州",  "group": "yellow",    "price": 2800, "rent": [240, 1200, 3600, 8500, 10250, 12000]},
    {"id": 30, "type": "gotojail", "name": "入狱"},
    {"id": 31, "type": "prop",     "name": "广州",  "group": "green",     "price": 3000, "rent": [260, 1300, 3900, 9000, 11000, 12750]},
    {"id": 32, "type": "prop",     "name": "深圳",  "group": "green",     "price": 3000, "rent": [260, 1300, 3900, 9000, 11000, 12750]},
    {"id": 33, "type": "fate",     "name": "命运"},
    {"id": 34, "type": "prop",     "name": "厦门",  "group": "green",     "price": 3200, "rent": [280, 1500, 4500, 10000, 12000, 14000]},
    {"id": 35, "type": "rail",     "name": "国际机场", "price": 2000},
    {"id": 36, "type": "chance",   "name": "机会"},
    {"id": 37, "type": "prop",     "name": "北京",  "group": "darkblue",  "price": 3500, "rent": [350, 1750, 5000, 11000, 13000, 15000]},
    {"id": 38, "type": "tax",      "name": "豪宅税", "amount": 1000},
    {"id": 39, "type": "prop",     "name": "上海",  "group": "darkblue",  "price": 4000, "rent": [500, 2000, 6000, 14000, 17000, 20000]},
]

# 卡牌效果结构化字段：
#  text        显示文案
#  money       直接收支（正为收入）
#  move_to     移动到指定格（经过起点领薪）
#  move_back   后退 n 格
#  to_jail     入狱
#  jail_card   获得免费出狱卡
#  collect_each从其他每位存活玩家收取
#  pay_each    付给其他每位玩家
#  repair      维修费 {house, hotel}
#  to_pot      金额进入奖池（免费停车）
TAX_BAIL = 500          # 保释金
GO_SALARY = 2000        # 经过起点薪金

CHANCE_CARDS = [
    {"text": "前进到起点，领取薪金 ￥2000！", "move_to": 0},
    {"text": "银行发放年终红利，收 ￥800。", "money": 800},
    {"text": "超速驾驶罚款，缴纳 ￥300。", "money": -300, "to_pot": 300},
    {"text": "机会！前进到高铁站。", "move_to": 25},
    {"text": "踏上前往上海的航班，前进到上海。", "move_to": 39},
    {"text": "去北京参加峰会，前进到北京。", "move_to": 37},
    {"text": "酒驾被查，立即入狱！", "to_jail": True},
    {"text": "律师帮忙搞定，获得免费出狱许可证（保留备用）。", "jail_card": True},
    {"text": "房产维修评估：每栋房屋付 ￥250，每座酒店付 ￥1000。", "repair": {"house": 250, "hotel": 1000}},
    {"text": "回忆杀！后退 3 格。", "move_back": 3},
    {"text": "今天你过生日，每位玩家送你 ￥200。", "collect_each": 200},
    {"text": "当选业委会主席，请每位玩家喝咖啡 ￥300。", "pay_each": 300},
    {"text": "炒股大赚，收 ￥1000。", "money": 1000},
    {"text": "乱停车罚款，缴纳 ￥200。", "money": -200, "to_pot": 200},
]

FATE_CARDS = [
    {"text": "银行系统故障，多打了 ￥2000，归你了。", "money": 2000},
    {"text": "感冒就医，支付医药费 ￥500。", "money": -500, "to_pot": 500},
    {"text": "清仓二手数码，回血 ￥800。", "money": 800},
    {"text": "社区志愿服务表彰，获得免费出狱许可证（保留备用）。", "jail_card": True},
    {"text": "卷入纠纷，立即入狱！", "to_jail": True},
    {"text": "缴纳物业费 ￥700。", "money": -700, "to_pot": 700},
    {"text": "理财分红到账，收 ￥1000。", "money": 1000},
    {"text": "双十一剁手，支出 ￥600。", "money": -600, "to_pot": 600},
    {"text": "你抽中公司年会二等奖，收 ￥300。", "money": 300},
    {"text": "给每位玩家发红包 ￥250。", "pay_each": 250},
    {"text": "老友还钱，收 ￥500。", "money": 500},
    {"text": "房子漏水维修，每栋房屋付 ￥200，每座酒店付 ￥800。", "repair": {"house": 200, "hotel": 800}},
]

PLAYER_COLORS = ["#e74c3c", "#3b82f6", "#2ecc71", "#f1c40f", "#a855f7", "#f97316"]
PLAYER_EMOJIS = ["🎩", "🚗", "🐕", "⛵", "👟", "🦊"]

GROUP_MEMBERS = {}
for _t in TILES:
    if _t.get("group"):
        GROUP_MEMBERS.setdefault(_t["group"], []).append(_t["id"])


def tile_by_id(tid):
    return TILES[tid]
