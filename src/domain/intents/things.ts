/**
 * The things people buy, carry or pay for, without accents and in singular.
 * Without commas, nothing else says where an item ends: "leche huevos" are two
 * and "queso crema" is one. They are whole kinds of things, not the ones of the
 * evaluation. A list with a word that isn't here can be left without proposal,
 * but it must never be cut in the wrong place.
 */
import { isModifierInSpanish, MODIFIERS_EN, THINGS_LIKE_MODIFIERS, type RuleLanguage } from './lexicon.ts'

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean))
/** One in each line or between commas. */
const phrases = (list: string): readonly (readonly string[])[] =>
  list.split(/[,\n]/).map((phrase) => phrase.trim().split(/\s+/)).filter(([first]) => first)

const THINGS: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words(`
    pan leche huevo queso mantequilla margarina yogur yogurt crema nata manteca arroz fideo pasta tallarin espagueti macarron
    harina azucar sal pimienta aceite vinagre avena cereal granola quinua quinoa lenteja frijol garbanzo poroto arveja haba soya
    soja maiz choclo maicena levadura gelatina miel mermelada dulce chocolate cacao cocoa cafe te mate yerba infusion manzanilla
    canela vainilla oregano comino albahaca perejil cilantro romero laurel tomillo menta curry azafran condimento especia aji
    mostaza mayonesa ketchup salsa caldo sopa pure atun sardina pescado marisco camaron salmon trucha pollo pavo carne res
    cerdo cordero chorizo salchicha salame jamon tocino mortadela hamburguesa milanesa bife lomo costilla pechuga
    papa patata camote yuca zanahoria cebolla ajo tomate lechuga repollo espinaca acelga apio brocoli coliflor pepino pepinillo
    pimiento pimenton morron locoto berenjena calabaza zapallo zapallito calabacin remolacha betabel rabano champinon hongo palta
    aguacate aceituna ensalada verdura legumbre fruta manzana banana platano naranja mandarina limon lima pera uva durazno melocoton
    ciruela cereza guinda frutilla fresa frambuesa arandano mora sandia melon pina ananas mango papaya maracuya kiwi higo coco nuez
    almendra mani cacahuate cacahuete pasa datil avellana pistacho semilla helado torta pastel galleta galletita bizcocho empanada
    pizza sandwich tortilla tostada arepa alfajor caramelo chicle golosina postre flan jugo zumo gaseosa refresco soda agua cerveza
    vino ron vodka whisky singani pisco champan sidra licor hielo leche carbon lena
    jabon champu shampoo acondicionador desodorante perfume colonia crema gel peine cepillo dentifrico enjuague hilo afeitadora
    rasuradora maquinilla algodon hisopo curita venda gasa alcohol termometro ibuprofeno paracetamol aspirina jarabe pastilla
    vitamina medicamento medicina remedio antibiotico pomada protector bloqueador repelente panal toallita toalla servilleta papel
    panuelo condon preservativo maquillaje labial esmalte acetona
    detergente suavizante lavandina cloro lejia limpiavidrios limpiador desinfectante esponja estropajo trapo escoba trapeador
    recogedor balde bolsa guante fosforo encendedor vela foco bombilla lampara linterna pila bateria cargador cable enchufe
    extension adaptador auricular audifono parlante mouse raton teclado impresora cartucho tinta tablet laptop computadora celular
    telefono television tele control funda mochila maleta billetera cartera
    clavo tornillo tuerca perno taladro martillo destornillador alicate sierra lija pintura brocha rodillo pegamento cola silicona
    cemento arena ladrillo madera tabla manguera candado llave cerradura cinta soga cuerda alambre broca escalera carretilla pala
    cuaderno libro lapiz lapicero boligrafo marcador resaltador goma borrador sacapuntas regla compas tijera cartulina carpeta hoja
    folder sobre estampilla corchete engrapadora grapa clip plastilina acuarela tempera agenda calculadora
    plato vaso copa taza cubierto cuchara cucharita cuchillo tenedor olla sarten fuente bandeja jarra termo tupper mantel colador
    sabana almohada frazada manta colcha cortina alfombra colchon silla mesa espejo reloj perchero florero
    camisa camiseta polera remera pantalon short falda vestido chaqueta campera abrigo chompa sueter buzo media calcetin zapato
    zapatilla sandalia bota gorro gorra sombrero bufanda cinturon corbata ropa pijama calzon calzoncillo sosten malla traje paraguas
    gafa lente anteojo flor planta maceta tierra fertilizante abono globo pinata regalo tarjeta juguete pelota muneca rompecabezas
    alimento comida collar correa alpiste arenero
    pasaporte carnet boleto entrada documento dinero efectivo carpa bolso
    chia linaza ajonjoli sesamo pasa tofu alga tahini hummus chancaca panela stevia edulcorante endulzante saborizante colorante
    membrillo toronja pomelo tuna tamarindo carambola chirimoya guayaba guanabana nabo esparrago alcachofa puerro cebollin
    jengibre curcuma romero eneldo tocineta panceta lenguado merluza langostino pulpo calamar mejillon chuleta matambre
    charque higado requeson ricota cuajada nugget wafle panqueque queque brownie malvavisco gomita chupetin turron cancha pipoca
    canchita snack papita nacho barrita energizante
    plumon crayon crayola corrector perforadora engrapador liga chinche alfiler aguja boton cierre tela lana elastico
    velcro iman lupa linterna repisa estante cajon percha gancho broche balanza licuadora batidora tostadora plancha ventilador
    estufa cafetera hervidor microondas jabonera basurero cesto tacho felpudo toldo hamaca sombrilla flotador colchoneta
    andador mamadera chupete babero biberon talco cochecito pulsera anillo arete aro cadena
    fusible interruptor tomacorriente canilla grifo tubo codo valvula sellador barniz esmalte diluyente thinner aguarras estopa
    lubricante refrigerante llanta neumatico bujia
    alquiler renta luz gas internet cable hipoteca expensa impuesto seguro matricula pension colegiatura multa patente
  `),
  en: words(`
    bread milk egg cheese butter margarine yogurt yoghurt cream rice pasta noodle spaghetti macaroni flour sugar salt pepper oil
    vinegar oat oatmeal cereal granola quinoa lentil bean chickpea pea corn cornstarch yeast gelatin honey jam jelly syrup
    chocolate cocoa coffee tea cinnamon vanilla oregano cumin basil parsley cilantro rosemary thyme mint ginger curry spice mustard
    mayonnaise mayo ketchup salsa sauce broth stock soup tuna sardine fish shrimp salmon trout chicken turkey meat beef pork lamb
    sausage ham bacon salami steak burger rib tofu hummus guacamole
    potato yam carrot onion garlic tomato lettuce cabbage spinach kale celery broccoli cauliflower cucumber pickle eggplant
    zucchini squash pumpkin beet radish mushroom avocado olive salad vegetable veggie fruit apple banana orange tangerine
    lemon lime pear grape peach plum cherry strawberry raspberry blueberry blackberry watermelon melon pineapple mango papaya kiwi
    fig coconut nut walnut almond peanut cashew raisin date hazelnut pistachio seed cake pie cookie cracker muffin bagel croissant
    donut doughnut bun roll tortilla pizza sandwich taco pancake waffle popcorn pretzel chip candy gum dessert pudding juice soda
    water beer wine rum vodka whiskey champagne cider lemonade ice charcoal firewood
    soap shampoo conditioner deodorant perfume lotion gel comb brush toothbrush toothpaste mouthwash floss razor cotton bandage
    band-aid gauze alcohol thermometer ibuprofen paracetamol acetaminophen aspirin tylenol medicine medication vitamin ointment
    sunscreen repellent diaper wipe formula towel napkin tissue paper condom makeup lipstick
    detergent softener bleach cleaner disinfectant sponge rag broom mop dustpan bucket bag glove match lighter candle bulb lamp
    flashlight battery charger cable plug adapter headphone earbud speaker mouse keyboard printer cartridge ink toner tablet laptop
    computer cellphone phone tv remote backpack suitcase wallet purse
    nail screw nut bolt washer drill hammer screwdriver plier wrench saw sandpaper paint paintbrush roller glue silicone cement
    sand brick wood plank hose padlock key lock tape rope string wire ladder wheelbarrow shovel rake
    notebook book pencil pen marker highlighter eraser sharpener ruler scissor cardboard folder binder envelope stamp stapler
    staple clip crayon calculator planner
    plate glass cup mug spoon fork knife pot pan bowl tray pitcher thermos tablecloth strainer foil
    sheet pillow blanket curtain rug mattress chair table mirror clock vase
    shirt t-shirt pants jeans short skirt dress jacket coat sweater hoodie sock shoe sneaker sandal boot hat cap scarf belt tie
    clothes pajama underwear bra swimsuit suit umbrella sunglass glasses
    flower plant pot soil fertilizer balloon gift present card toy ball doll puzzle tent cooler
    kibble litter birdseed leash collar
    kimchi seaweed tempeh tahini chia flaxseed sesame stevia sweetener molasses relish gravy cranberry grapefruit guava apricot
    nectarine pomegranate artichoke asparagus leek shallot scallion turnip parsnip okra arugula turmeric paprika dill sage
    tilapia cod crab lobster clam oyster squid jerky pepperoni salami prosciutto brisket parmesan mozzarella cheddar feta ricotta
    brie gouda brownie cupcake marshmallow lollipop granola snack cooler jello
    chalk whiteboard pin needle thread button zipper fabric yarn elastic velcro magnet hook hanger shelf drawer scale blender
    mixer toaster iron fan heater kettle basket doormat hammock
    pacifier bib rattle stroller bracelet ring earring necklace
    fuse switch faucet pipe valve sealant varnish thinner lubricant antifreeze coolant tire
    passport ticket id cash money
    rent electricity gas internet cable mortgage tax insurance tuition fine
  `),
}

/** Two names that are one thing: "queso crema", "olive oil". */
const COMPOUNDS: Record<RuleLanguage, readonly (readonly string[])[]> = {
  es: phrases(`
    queso crema, queso fresco, queso mozzarella, queso muzzarella, queso cheddar, queso gouda, queso edam, queso brie
    papel aluminio, papel film, papel manteca, papel toalla, papel bond, papel carta, papel cocina, papel lija, papel regalo
    yerba mate, te verde, te negro, pan lactal, pan pita, pan baguette, pan arabe, pan frances, pan integral
    tomate cherry, tomate perita, tomate pera, arroz basmati, arroz jazmin, arroz arborio, harina leudante, harina maiz
    galleta maria, galleta soda, galleta oreo, pila aa, pila aaa, pila doble a, pila triple a, foco led, bombilla led, luz led
    cinta scotch, cinta aisladora, cinta masking, cinta metrica, coca cola, coca zero, pez espada, salsa soya, salsa soja
    salsa barbacoa, salsa bbq, salsa picante, salsa pesto, aceite oliva, aceite girasol, crema dental, pasta dental, hilo dental
    cable usb, cable hdmi, cable vga, memoria usb, tarjeta sd, disco duro, control remoto, hoja carta, hoja oficio, sofa cama
    bolsa ziploc, vino rose, vino malbec, vino cabernet, vino merlot, jabon liquido, agua mineral, agua tonica, agua oxigenada
    crema chantilly, lapiz labial, pollo broaster, carne molida, carne picada, sal gruesa, sal marina, llave allen, llave inglesa
    cafe expreso, cafe espresso, cafe molido, leche evaporada, leche condensada, leche almendra, chocolate amargo, silla gamer
    ropa interior, ropa bebe, traje bano, palta hass, atun lomito
  `),
  en: phrases(`
    olive oil, coconut oil, corn oil, fish oil, cooking oil, olive bread, orange juice, apple juice, tomato juice, lemon juice
    peanut butter, almond butter, ice cream, ice pack, ice tray, cream cheese, cottage cheese, goat cheese, string cheese
    parmesan cheese, mozzarella cheese, cheddar cheese, feta cheese, ricotta cheese, gouda cheese, brie cheese
    chocolate milk, coconut milk, almond milk, chocolate chip, chocolate cookie, chocolate chip cookie, chocolate bar
    chocolate cake, chocolate syrup, potato chip, potato salad, tortilla chip, corn chip, corn tortilla, corn flake, corn bread
    corn syrup, corn dog, chicken breast, chicken wing, chicken thigh, chicken soup, chicken broth, chicken stock, chicken nugget
    chicken salad, beef jerky, beef broth, beef stock, pork chop, pork rib, turkey breast, fish stick, fish food, tuna salad
    garlic bread, garlic powder, garlic salt, onion powder, onion ring, ginger ale, ginger tea, mint tea, mint gum, honey mustard
    tomato sauce, tomato paste, tomato soup, soy sauce, hot sauce, pasta sauce, pizza sauce, pizza dough, bbq sauce, fish sauce
    coffee filter, coffee bean, coffee creamer, coffee maker, coffee mug, tea bag, tea towel, rice cake, rice vinegar, rice cooker
    rice noodle, egg noodle, egg roll, bread crumb, bread flour, butter knife, cheese stick, cheese slice, cake mix, pancake mix
    pancake syrup, maple syrup, vanilla extract, vanilla ice cream, chocolate ice cream, strawberry ice cream, vanilla yogurt
    pepper spray, salad dressing, water bottle, water filter, wine glass, wine opener, beer glass, gas can
    toilet paper, toilet brush, toilet cleaner, toilet seat, paper towel, paper plate, paper cup, paper napkin, paper bag
    paper clip, printer paper, printer ink, wrapping paper, tissue paper, wax paper, parchment paper, baking paper, construction paper
    dish soap, dish towel, dish rack, dish detergent, hand soap, hand cream, hand towel, hand sanitizer, body wash, body lotion
    body soap, body spray, face wash, face cream, face mask, face towel, bath towel, bath mat, bath soap, shower gel, shower curtain
    shower cap, hair gel, hair dryer, hair brush, hair tie, hair spray, nail polish, nail clipper, nail file, cotton ball
    cotton swab, cotton pad, shaving cream, shaving foam, dental floss, baby wipe, baby food, baby formula, baby shampoo, baby powder
    trash bag, trash can, garbage bag, garbage can, laundry detergent, laundry soap, laundry basket, fabric softener, freezer bag
    sandwich bag, plastic bag, plastic wrap, aluminum foil, tin foil, glass cleaner, window cleaner, floor cleaner, oven cleaner
    light bulb, flash light, flash drive, extension cord, phone charger, phone case, laptop charger, usb cable, hdmi cable, aa battery
    aaa battery, power strip, power bank, power adapter, power cord, memory card, sd card, remote control, mouse pad
    duct tape, masking tape, packing tape, electrical tape, scotch tape, tape measure, measuring tape, wood glue, super glue
    glue stick, glue gun, paint brush, paint roller, paint thinner, sand paper, drill bit, work glove, push pin, wall paint
    book bag, book cover, note book, pencil case, pencil sharpener, index card, sticky note, gift card, gift bag, gift wrap
    birthday card, birthday cake, birthday candle, greeting card, credit card, playing card, table cloth, pot holder, frying pan
    baking pan, baking sheet, baking soda, baking powder, cutting board, can opener, bottle opener, measuring cup, pillow case
    sleeping bag, lunch box, tent stake, bike lock, bike pump, dog food, dog treat, dog leash, dog bed, dog toy, cat food
    cat litter, cat treat, cat toy, bird seed, bird food, plant food, plant pot, potting soil, garden hose, flower pot, bug spray
    rain coat, rain boot, flip flop, tennis ball, tennis shoe, running shoe, dress shoe, dress shirt, bow tie, swim suit
    sun screen, sun glasses, sun hat, bell pepper, black pepper, chili pepper, chili powder, brown sugar, sea salt, hot dog
    hot chocolate, hot dog bun, hamburger bun, burger bun, burger patty, sour cream, whipped cream, heavy cream, sweet potato
    green bean, black bean, kidney bean, green onion, dry cleaning, car wash, car charger, car seat
  `),
}

/** Names with a preposition: what comes after them is another thing. */
const NAMES_WITH_PREPOSITION: Record<RuleLanguage, readonly (readonly string[])[]> = {
  es: phrases('arroz con leche, agua con gas, agua sin gas, cerveza sin alcohol, leche sin lactosa'),
  en: phrases('soda without sugar, beer without alcohol, milk without lactose'),
}

/** Fixed names with "and": whatever the rest of the list says, they are one thing. */
const FIXED_PAIRS = phrases(`
  mac and cheese, macaroni and cheese, fish and chip, half and half, cookie and cream, surf and turf, gin and tonic
  rum and coke, black and decker, arm and hammer, head and shoulder, hook and loop, nut and bolt, arroz y frijol, rice and bean
  johnson y johnson, johnson and johnson, dungeon and dragon, macarron y queso
`)
/** One thing or two: "pan, sal y pimienta" are three, but "champú, sal y pimienta y servilletas" has one that goes together. */
const LOOSE_PAIRS = phrases(`
  salt and pepper, bread and butter, ham and cheese, peanut butter and jelly, peanut butter and jam, bacon and egg
  salt and vinegar, lettuce and tomato, chip and salsa, chip and dip, chip and guacamole, cheese and cracker, cream and sugar
  oil and vinegar, milk and cookie, needle and thread, pen and paper, pencil and paper, bucket and mop, broom and dustpan
  shampoo and conditioner, knife and fork, fork and knife, cup and saucer, lock and key, bat and ball, sweet and sour, garlic and herb
  honey and mustard, onion and garlic, spaghetti and meatball, macaroni and tuna, coffee and cream, soap and water
  jamon y queso, queso y jamon, sal y pimienta, pan y mantequilla, pan y manteca, aceite y vinagre, aguja e hilo, hilo y aguja, lapiz y papel
  papel y lapiz, balde y trapeador, escoba y recogedor, champu y acondicionador, cuchillo y tenedor, tomate y queso, queso y tomate
  lechuga y tomate, tomate y lechuga, tomate y cebolla, cebolla y tomate, sal y limon, limon y sal, sal y vinagre, crema y galleta
  galleta y crema, menta y chocolate, chocolate y menta, dulce y salado, blanco y negro, pala y escoba, leche y azucar
`)

/** What a dish is made of: "ensalada de tomate y cebolla", "burger with lettuce and tomato". */
const MIXTURES = words(`
  sandwich sanduche emparedado bocadillo hamburguesa pizza torta tarta pastel empanada taco ensalada sopa jugo zumo batido licuado
  helado omelette tortilla salsa wrap burrito arepa pure guiso relleno milanesa croqueta quesadilla
  burger cake pie salad soup juice smoothie milkshake omelet quesadilla bagel sub toast
`)
const FILLINGS = words(`
  jamon queso pollo carne atun tomate lechuga cebolla palta aguacate pepino zanahoria apio espinaca champinon hongo choclo pina
  naranja mandarina manzana banana platano frutilla fresa frambuesa mora arandano mango maracuya papaya durazno melon limon coco
  vainilla chocolate crema menta miel nuez almendra canela sal ajo huevo tocino mostaza mayonesa ketchup aji pimienta perejil
  ham cheese chicken beef tuna turkey tomato lettuce onion avocado cucumber carrot celery spinach mushroom corn pineapple orange
  apple strawberry raspberry blueberry peach lemon lime coconut vanilla cream mint honey nut walnut almond cinnamon salt garlic
  egg bacon mustard mayo mayonnaise pepper vinegar jam jelly butter basil parsley
`)

/** Alone they are a thing, but they can also say what the next one is made of: "chicken soup". */
const FLAVOURS_EN = words(`
  chicken beef pork turkey fish garlic onion butter cheese chocolate coffee tea vanilla coconut corn paper rice ginger honey
  cinnamon mint shrimp tuna bacon ham pumpkin wood plastic glass cotton curry mushroom pasta pizza
`)
const TAKES_FLAVOURS_EN = words(`
  soup salad sauce bread chip cookie cake pie powder sandwich pizza broth stock cracker cream popcorn burger spread syrup muffin
  roll bar seed oil tea noodle taco sausage bagel pancake pudding candy butter cheese vinegar
  bag box cup plate bowl spoon fork knife towel napkin plank ball glue
`)
/** Never a thing on their own, before the one they describe: "smoked salmon", "colored pencils". */
const describesInEnglish = (plain: string): boolean =>
  (MODIFIERS_EN.has(plain) && !STAND_ALONE_EN.has(plain)) || MORE_MODIFIERS_EN.has(plain) || (/.{3}ed$/.test(plain) && !NOT_PARTICIPLES.has(plain))
const STAND_ALONE_EN = words('chicken beef pork garlic paper water ice cream fabric')
const MORE_MODIFIERS_EN = words(`
  apple orange lemon lime tomato onion potato carrot egg banana cherry strawberry blueberry raspberry peach almond peanut
  wheat grain rye white fine thick thin soft hard dark raw ripe organic vegan plain spicy mild salty bitter unsalted low fat free lean
  boneless skinless instant decaf mineral tonic greek french italian mexican swiss chinese japanese english spanish american
  leather metal steel stainless silver gold cotton wool silk waterproof disposable reusable portable rechargeable wireless
  digital electrical dental facial feminine medium huge tiny long short wide mini double single triple nice good cheap best
  sea bath trash garbage dish laundry toilet hand face body
  shaving wrapping packing measuring frying cutting baking sleeping running cooking potting
  assorted fresh loose regular heavy pickled
  brussels virgin vanilla maple wooden smart sticky spare extra
`)
const NOT_PARTICIPLES = words('bed seed weed reed shed thread bread feed flaxseed birdseed')

const VOWEL_ENDING = /[aeiou]s$/
/** The same word in singular, if it is a known one. */
function singular(plain: string, known: (word: string) => boolean): string | null {
  const forms = [plain]
  if (plain.endsWith('s')) forms.push(plain.slice(0, -1))
  if (plain.endsWith('es')) forms.push(plain.slice(0, -2))
  if (plain.endsWith('ies')) forms.push(`${plain.slice(0, -3)}y`)
  if (plain.endsWith('ces')) forms.push(`${plain.slice(0, -3)}z`)
  if (plain.endsWith('ves')) forms.push(`${plain.slice(0, -3)}f`, `${plain.slice(0, -3)}fe`)
  return forms.find(known) ?? null
}
const isIn = (set: ReadonlySet<string>) => (plain: string) => singular(plain, (word) => set.has(word)) !== null
export const isThing = (plain: string, language: RuleLanguage): boolean => isIn(THINGS[language])(plain)
export const isMixture = isIn(MIXTURES)
export const isFilling = isIn(FILLINGS)
export const isFlavourEnglish = (plain: string): boolean => FLAVOURS_EN.has(plain)
export const takesFlavourEnglish = isIn(TAKES_FLAVOURS_EN)

/** Adjectives, or what works as one. A thing that looks like one is a thing: "gaseosa", "suavizante". */
export function isDescription(plain: string, language: RuleLanguage): boolean {
  if (language === 'en') return describesInEnglish(plain)
  if (plain === 'dulce' || plain === 'dulces') return true
  return !isThing(plain, 'es') && !THINGS_LIKE_MODIFIERS.has(plain) && (isModifierInSpanish(plain) || MORE_MODIFIERS_ES.has(plain) || MORE_MODIFIERS_ES.has(plain.replace(/e?s$/, '')))
}
const MORE_MODIFIERS_ES = words(`
  celeste violeta beige turquesa mediano mediana mini gigante triple alto alta ancho ancha angosto angosta delgado delgada
  redondo redonda magro magra tierno tierna maduro madura cocido cocida acido acida amargo amarga agrio agria salado salada suave
  duro dura blando blanda liquido liquida humedo humeda instantaneo instantanea vegano vegana casero casera criollo criolla marino
  marina mineral serrano serrana parmesano griego griega frances francesa italiano italiana arabe aleman alemana ruso rusa espanol
  espanola ingles inglesa chino china japones japonesa mexicano mexicana boliviano boliviana argentino argentina peruano peruana
  crespo crespa romano romana repollado morocho morocha lacio lisa liso rizado
  colombiano colombiana chileno chilena suizo suiza americano americana alcalina alcalino adhesivo adhesiva termico escolar infantil
  dental corporal facial capilar nasal solar intimo intima diario diaria viejo vieja tinto light diet zero premium especial normal
  regular comun mixto mixta vegetariano vegetariana sintetico interior exterior electrico portatil gordo gorda bajo baja
`)

/** In English, nothing in plural describes the next word. */
export const isPlural = (plain: string): boolean =>
  plain.length > 3 && plain.endsWith('s') && !/(?:ss|us)$/.test(plain) && !NOT_PLURALS.has(plain)
const NOT_PLURALS = words('swiss brussels tennis christmas asparagus gas citrus canvas chess lens molasses')
export const isPluralInSpanish = (plain: string): boolean => plain.length > 3 && VOWEL_ENDING.test(plain) && !/^(?:gas|mes|tres|seis|paraguas|virus)$/.test(plain)

/** How many words from the start of the list are one known name, or 0. */
export function compoundAt(following: readonly string[], language: RuleLanguage): number {
  let longest = 0
  for (const compound of compoundsBy(language).get(singularOf(following[0] ?? '')) ?? []) {
    const matches = compound.every((word, index) => {
      const found = following[index]
      return found !== undefined && (found === word || singular(found, (form) => form === word) !== null)
    })
    if (matches) longest = Math.max(longest, compound.length)
  }
  return longest
}
const singularOf = (plain: string) => plain.replace(/s$/, '')
const indexes = new Map<RuleLanguage, Map<string, (readonly string[])[]>>()
function compoundsBy(language: RuleLanguage): Map<string, (readonly string[])[]> {
  const known = indexes.get(language)
  if (known) return known
  const index = new Map<string, (readonly string[])[]>()
  for (const compound of COMPOUNDS[language]) {
    const first = singularOf(compound[0]!)
    index.set(first, [...(index.get(first) ?? []), compound])
  }
  indexes.set(language, index)
  return index
}

/** Do these three words make a name such as "arroz con leche"? */
export const isKnownName = (plain: readonly string[], language: RuleLanguage): boolean =>
  NAMES_WITH_PREPOSITION[language].some((name) => plain.length === name.length && name.every((word, index) => sameWord(plain[index]!, word)))

/** Is there a pair around the conjunction that comes after `before` and before `after`? How many words it takes on each side. */
export function pairAround(before: readonly string[], after: readonly string[]): { kind: 'fixed' | 'loose'; left: number; right: number } | null {
  for (const [kind, pairs] of [['fixed', PAIR_SIDES.fixed], ['loose', PAIR_SIDES.loose]] as const) {
    for (const { left, right } of pairs) {
      const start = before.slice(-left.length)
      const isLeft = start.length === left.length && left.every((word, index) => sameWord(start[index]!, word))
      if (isLeft && right.every((word, index) => after[index] !== undefined && sameWord(after[index]!, word))) {
        return { kind, left: left.length, right: right.length }
      }
    }
  }
  return null
}
const sameWord = (found: string, word: string) => found === word || singular(found, (form) => form === word) !== null
const sides = (pairs: readonly (readonly string[])[]) =>
  pairs.map((pair) => {
    const middle = pair.findIndex((word) => word === 'and' || word === 'y' || word === 'e')
    return { left: pair.slice(0, middle), right: pair.slice(middle + 1) }
  })
const PAIR_SIDES = { fixed: sides(FIXED_PAIRS), loose: sides(LOOSE_PAIRS) }
