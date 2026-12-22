// 英語・中国語（簡体字）のカタログ（データの言葉）。キーは ja.ts の JA と同じ（test/i18n-langs.test.ts で過不足とパラメータを照合）。
// 理由・値動き・最安の記録・長期の価格・順位・商品の種類（kind.<コード>）・楽天の大ジャンル（genre.<ID>）。
// 画面の言葉は ui.ts。値に < > and " は入れない
import { KIND_CODES } from './keys';

type Words = Record<string, string>;

const KIND_EN: Record<string, string> = {
  smartphone: 'Smartphone', tablet: 'Tablet', laptop: 'Laptop', desktop_pc: 'Desktop PC', monitor: 'Monitor',
  keyboard: 'Keyboard', mouse: 'Mouse', printer: 'Printer', storage: 'Storage', memory_card: 'Memory card',
  router: 'Router', charger: 'Charger', power_bank: 'Power bank', cable: 'Cable', earphones: 'Earphones',
  headphones: 'Headphones', speaker: 'Speaker', tv: 'TV', camera: 'Camera', smartwatch: 'Smartwatch',
  watch: 'Watch', game_console: 'Game console', video_game: 'Video game', pc_parts: 'PC parts', pc_peripheral: 'PC accessory',
  phone_accessory: 'Phone accessory', battery: 'Battery', fridge: 'Fridge', washer: 'Washer', vacuum: 'Vacuum',
  microwave: 'Microwave', rice_cooker: 'Rice cooker', kitchen_appliance: 'Kitchen appliance', air_conditioner: 'Air conditioner',
  climate_appliance: 'Heating and cooling', lighting: 'Lighting', beauty_appliance: 'Beauty device', health_appliance: 'Health device',
  household: 'Household', detergent: 'Detergent', kitchenware: 'Kitchenware', storage_goods: 'Storage', bedding: 'Bedding',
  furniture: 'Furniture', interior: 'Home decor', stationery: 'Stationery', tools: 'Tools', car_goods: 'Car accessory', food: 'Food',
  drink: 'Drink', alcohol: 'Alcohol', supplement: 'Supplement', cosmetics: 'Cosmetics', hair_care: 'Hair care',
  body_care: 'Body care', medicine: 'Medicine', fashion: 'Fashion', bag: 'Bag', shoes: 'Shoes', sports: 'Sports',
  outdoor: 'Outdoor', toy: 'Toy', baby: 'Baby', pet: 'Pet', book: 'Book', instrument: 'Instrument',
  wifi_rental: 'Wi-Fi rental', sim: 'SIM and plans', gift_card: 'Gift card', software: 'Software', service: 'Service',
  other: 'Other'
};
const KIND_ZH: Record<string, string> = {
  smartphone: '智能手机', tablet: '平板电脑', laptop: '笔记本电脑', desktop_pc: '台式电脑', monitor: '显示器',
  keyboard: '键盘', mouse: '鼠标', printer: '打印机', storage: '存储设备', memory_card: '存储卡',
  router: '路由器', charger: '充电器', power_bank: '充电宝', cable: '数据线', earphones: '耳机',
  headphones: '头戴式耳机', speaker: '音箱', tv: '电视', camera: '相机', smartwatch: '智能手表',
  watch: '手表', game_console: '游戏机', video_game: '游戏软件', pc_parts: '电脑配件', pc_peripheral: '电脑外设',
  phone_accessory: '手机配件', battery: '电池', fridge: '冰箱', washer: '洗衣机', vacuum: '吸尘器',
  microwave: '微波炉', rice_cooker: '电饭煲', kitchen_appliance: '厨房电器', air_conditioner: '空调',
  climate_appliance: '冷暖电器', lighting: '照明', beauty_appliance: '美容电器', health_appliance: '健康电器',
  household: '日用品', detergent: '洗涤剂', kitchenware: '厨房用品', storage_goods: '收纳用品', bedding: '床上用品',
  furniture: '家具', interior: '家居装饰', stationery: '文具', tools: '工具', car_goods: '汽车用品', food: '食品',
  drink: '饮料', alcohol: '酒类', supplement: '保健品', cosmetics: '化妆品', hair_care: '护发',
  body_care: '身体护理', medicine: '药品', fashion: '服饰', bag: '箱包', shoes: '鞋', sports: '运动用品',
  outdoor: '户外用品', toy: '玩具', baby: '母婴用品', pet: '宠物用品', book: '图书', instrument: '乐器',
  wifi_rental: 'Wi-Fi 租赁', sim: 'SIM 卡·网络', gift_card: '礼品卡', software: '软件', service: '服务',
  other: '其他'
};

// 楽天の大ジャンル（keys.ts の GENRE_NAMES と同じ ID）
const GENRE_EN: Record<string, string> = {
  '100005': 'DIY and garden', '100026': 'PC', '100227': 'Food', '100316': 'Drinks', '100371': "Women's fashion",
  '100433': 'Innerwear', '100533': 'Baby', '100804': 'Home decor', '100938': 'Health', '100939': 'Beauty',
  '101070': 'Outdoor', '101114': 'Car and motorbike', '101164': 'Hobby', '101205': 'Games', '101213': 'Pets',
  '101240': 'CD and DVD', '112493': 'Instruments', '200162': 'Books', '211742': 'AV and camera', '215783': 'Household',
  '216129': 'Accessories', '216131': 'Bags', '510915': 'Alcohol', '551167': 'Medicine', '551177': "Men's fashion",
  '558885': 'Shoes', '558929': 'Watches', '558944': 'Kitchen', '562637': 'Appliances', '564500': 'Smartphones',
  '566382': 'Toys'
};
const GENRE_ZH: Record<string, string> = {
  '100005': 'DIY·园艺', '100026': '电脑', '100227': '食品', '100316': '饮料', '100371': '女装',
  '100433': '内衣', '100533': '母婴', '100804': '家居装饰', '100938': '健康', '100939': '美容',
  '101070': '户外', '101114': '汽车·摩托', '101164': '兴趣爱好', '101205': '游戏', '101213': '宠物',
  '101240': 'CD·DVD', '112493': '乐器', '200162': '图书', '211742': '影音·相机', '215783': '日用品',
  '216129': '饰品', '216131': '箱包', '510915': '酒类', '551167': '药品', '551177': '男装',
  '558885': '鞋', '558929': '手表', '558944': '厨房', '562637': '家电', '564500': '手机',
  '566382': '玩具'
};

const kinds = (m: Record<string, string>) => Object.fromEntries(Object.values(KIND_CODES).map((code) => [`kind.${code}`, m[code]]));
const genres = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([id, s]) => [`genre.${id}`, s]));

export const EN: Words = {
  'reason.trap_hike': 'Price raised for {weeks} weeks right before the sale, then cut',
  'reason.trap_list': 'Only the list price is inflated; actually the usual price',
  'reason.weak_quality': 'Big discount, but weak reviews',
  'reason.old_lowest': 'Lowest price, but an older model (successor out)',
  'reason.old_cheap': 'Cheap, but an older model (successor out)',
  'reason.near_usual': 'About the usual price',
  'reason.market_far': 'Too far from other shops (maybe a different set)',
  'reason.market_clear': 'Clearly cheaper than other shops',
  'reason.market_slight': 'A bit cheaper than other shops',
  'reason.niche_real': 'A top pick in its niche, genuinely discounted',
  'reason.small_classic': 'Small discount on a well-rated staple',
  'reason.new_real': 'Latest model, genuinely discounted',
  'reason.lowest_ever': 'Lowest price on record',
  'reason.popular_real': 'Well-rated best seller, genuinely discounted',
  'reason.real': 'Genuine price drop',
  'reason.weak': 'The comparison price looks doubtful',
  'reason.resale': 'Sold at fixed price (not a discount)',
  'reason.virtual': 'Service or top-up (not a physical discount)',
  'reason.accessory': 'Accessory for a specific product',
  'reason.few_reviews': 'Few reviews so far',
  'reason.one_shop': 'Only one shop to compare',

  'short.trap_hike': 'Raised, then cut',
  'short.trap_list': 'Only list price is high',
  'short.weak_quality': 'Big discount, weak reviews',
  'short.old_lowest': 'Lowest, but older model',
  'short.old_cheap': 'Cheap, but older model',
  'short.near_usual': 'About the usual price',
  'short.market_far': 'Too far from other shops',
  'short.market_clear': 'Clearly below other shops',
  'short.market_slight': 'A bit below other shops',
  'short.niche_real': 'Niche top pick, discounted',
  'short.small_classic': 'Rated staple, small cut',
  'short.new_real': 'Latest model, real drop',
  'short.lowest_ever': 'Lowest on record',
  'short.popular_real': 'Rated best seller, real drop',
  'short.real': 'Genuine price drop',
  'short.weak': 'Comparison price doubtful',
  'short.resale': 'Fixed-price item',
  'short.virtual': 'Service or top-up',
  'short.accessory': 'Product-specific accessory',
  'short.few_reviews': 'Few reviews so far',
  'short.one_shop': 'Only one shop to compare',

  'trend.hike': 'Raised → cut',
  'trend.start': 'Tracking started',
  'trend.new_low': 'New low',
  'trend.plunge': 'Sharp drop',
  'trend.gradual': 'Steady decline',
  'trend.flat': 'Flat',

  'rec.all': 'All-time low',
  'rec.90': '90-day low',
  'rec.first': 'Lowest since tracking',
  'rec.days': 'Lowest in {days} days',

  'long.y1': '1-year low on Amazon {price} ({month})',
  'long.y1low': '1-year low',

  'rank': '#{rank} in {genre}',

  ...kinds(KIND_EN),
  ...genres(GENRE_EN)
};

export const ZH: Words = {
  'reason.trap_hike': '促销前{weeks}周先涨价，再降价',
  'reason.trap_list': '只是参考价虚高，实际是平时的价格',
  'reason.weak_quality': '折扣大，但评价不佳',
  'reason.old_lowest': '最低价，但是旧款（已有新款）',
  'reason.old_cheap': '便宜，但是旧款（已有新款）',
  'reason.near_usual': '和平时价格差不多',
  'reason.market_far': '和其他店差距过大（可能套装不同）',
  'reason.market_clear': '明显低于其他店',
  'reason.market_slight': '略低于其他店',
  'reason.niche_real': '细分领域的佳品真降价',
  'reason.small_classic': '折扣不大，但是好评经典款',
  'reason.new_real': '最新款真降价',
  'reason.lowest_ever': '历史最低',
  'reason.popular_real': '好评热卖款真降价',
  'reason.real': '真降价',
  'reason.weak': '比较用的原价可疑',
  'reason.resale': '按定价销售（不是降价）',
  'reason.virtual': '服务·充值类（不是实物降价）',
  'reason.accessory': '特定产品的配件',
  'reason.few_reviews': '评价还很少',
  'reason.one_shop': '只有一家店可比较',

  'short.trap_hike': '先涨价再降价',
  'short.trap_list': '只是参考价高',
  'short.weak_quality': '折扣大·评价不佳',
  'short.old_lowest': '最低价但是旧款',
  'short.old_cheap': '便宜但是旧款',
  'short.near_usual': '和平时价格差不多',
  'short.market_far': '和其他店差距过大',
  'short.market_clear': '明显低于其他店',
  'short.market_slight': '略低于其他店',
  'short.niche_real': '细分佳品降价',
  'short.small_classic': '好评经典·小幅降价',
  'short.new_real': '最新款真降价',
  'short.lowest_ever': '历史最低',
  'short.popular_real': '好评热卖款真降价',
  'short.real': '真降价',
  'short.weak': '比较用的原价可疑',
  'short.resale': '按定价销售',
  'short.virtual': '服务·充值类',
  'short.accessory': '特定产品的配件',
  'short.few_reviews': '评价还很少',
  'short.one_shop': '只有一家店可比较',

  'trend.hike': '涨价→降价',
  'trend.start': '开始记录',
  'trend.new_low': '刷新最低价',
  'trend.plunge': '近期骤降',
  'trend.gradual': '缓慢下降',
  'trend.flat': '持平',

  'rec.all': '史上最低',
  'rec.90': '90天最低',
  'rec.first': '记录以来最低',
  'rec.days': '{days}天来最低',

  'long.y1': '亚马逊1年最低 {price}（{month}）',
  'long.y1low': '1年最低',

  'rank': '{genre}第{rank}名',

  ...kinds(KIND_ZH),
  ...genres(GENRE_ZH)
};
