/**
 * The words the rules know, without accents. They are kinds of words, not the
 * ones of the evaluation: to cover a new case, add the whole kind.
 */
const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean))
const join = (...sets: ReadonlySet<string>[]): ReadonlySet<string> => new Set(sets.flatMap((set) => [...set]))

/** The two languages the rules can read. */
export type RuleLanguage = 'es' | 'en'

/*
 * What stops a proposal is read in both languages, whatever the one of the
 * note: a phone in Spanish can hold notes in English, and a "not" that nobody
 * understands would become a wrong contact.
 */

export const NEGATIONS = words(`
  no nunca jamas tampoco ni ningun ninguna
  not never cannot nor neither dont don't doesn't didn't isn't aren't wasn't weren't won't can't couldn't shouldn't
  wouldn't haven't hasn't hadn't doesnt didnt isnt
  nao non nicht kein pas
`)
/** "No olvidar", "don't forget": they ask for it to be done. */
export const REMINDERS_AFTER_NEGATION = words(`
  olvidar olvidarme olvidarnos olvidarse olvides olviden olvide olvidemos olvido dejar dejes dejemos falte falten
  forget miss later mas only solo solamente problem
`)
export const CONDITIONALS = words('si if unless salvo')
/** Something that was removed, or that isn't right. */
export const DISCARDED = words(`
  borrar borre borrado borrada borramos eliminar elimine eliminado eliminamos quitar quite bloquear bloquee bloqueado
  equivocado equivocada incorrecto incorrecta falso falsa estafa spam cancelado cancelada anulado
  delete deleted remove removed erased block blocked wrong incorrect fake scam cancelled canceled
`)
/** The number that was: "era 7…", "my old number". */
export const FORMER = words('era eran fue tenia viejo antiguo anterior was were used old previous former')
/** The one that is, after saying which one isn't. */
export const CURRENT = words('ahora vale nuevo nueva actual correcto correcta bueno buena now new current correct right')

/** Keys and what they open. "Red" is the network in Spanish. The words of "Wi-Fi" are read one by one. */
export const SECRETS = words(`
  clave claves contrasena contrasenas contrasenia contrasenias contra pin pines codigo codigos puk acceso accesos usuario
  usuarios alarma candado combinacion
  password passwords passcode passcodes passphrase passwd pass pwd pw code codes login logins user username access alarm
  padlock combination
  wifi wi fi wlan ssid red redes internet network networks router modem hotspot
`)
/** A long number next to these isn't a phone. */
export const REFERENCES = join(SECRETS, words(`
  reserva reservas reservacion factura facturas pedido pedidos orden cuenta cuentas documento carnet carne cedula dni nif nie
  nit ruc rut curp cuit pasaporte licencia matricula placa patente poliza expediente tramite guia seguimiento rastreo envio
  paquete encomienda serie serial modelo lote referencia ref ticket boleto billete entrada recibo
  comprobante transferencia transferir deposito depositar iban ci cbu cvu clabe tarjeta contrato vuelo turno socio afiliado cliente caso caducidad
  vence caduca caducan vencimiento radicado folio prestamo medidor contador isbn issn imei sku ean swift coordenadas
  reservation booking invoice bill order account document id passport license licence plate policy tracking parcel package
  shipment reference receipt transfer card contract flight member membership customer case expires
  expiry expiration confirmation ssn claim loan meter routing tax model upc vin barcode coordinates
`))
/** Before a short number that isn't the start of a phone: "piso 4 7…". */
export const PLACES_WITH_NUMBER = words(`
  piso departamento depto dpto apartamento apto casa calle avenida av puerta nivel lugar interior bloque edificio sala
  habitacion local ruta km edad las
  floor apartment apt unit suite room house street level spot door building block route age gate
`)
export const AMOUNTS = words(`
  pesos peso bolivianos bs soles euros euro dolares dolar usd eur dollars dollar pounds quid km kg metros votos puntos
  personas habitantes millones miles veces anos dias
  people votes points miles meters metres steps pasos times years days million millions thousand
`)

const QUESTIONS_ES = words('cual cuales quien quienes donde cuanto cuanta cuantos cuantas')
const QUESTIONS_EN = words('what which who whom whose why how')
export const QUESTION_WORDS = join(QUESTIONS_ES, QUESTIONS_EN)
/** "Que", "como" and "cuando" also join sentences: only with their accent they always ask. */
export const ACCENTED_QUESTIONS: ReadonlySet<string> = new Set([
  'qué', 'cómo', 'cuándo', 'dónde', 'cuál', 'cuáles', 'quién', 'quiénes', 'cuánto', 'cuánta', 'cuántos', 'cuántas',
])
export const BEFORE_QUESTION = words('a de en con para por desde hasta y e o pero oye and but so hey at on to for from in with')
export const MAYBE_QUESTION_ES = words('como cuando')
export const AFTER_MAYBE_QUESTION_ES = words(`
  es era fue son eran esta estan estaba se me le puedo hago hice puse deje quede quedamos tengo tenia
`)
export const MAYBE_QUESTION_EN = words('when where')
export const STARTS_QUESTION_EN = words('did does is are was were isnt isn\'t aren\'t didn\'t doesn\'t')
export const AUXILIARIES_EN = words('do have has had can could should would will am may did does is are was were')
export const SUBJECTS_EN = words('i you he she it we they there this that my your his her our their the')
/** "Dime cuál…", "remind me what…" */
export const ASKS = words(`
  dime decime recuerdame recordame busca buscar encuentra muestrame averiguar preguntar se saber
  tell remind show find search wonder ask know check
`)

export const PHONE_NOUNS = words(`
  telefono telefonos tel telf tfno fono celular celulares cel celu movil fijo fax wpp whatsapp wasap wsp wa telegram contacto agenda
  phone phones cell cellphone mobile landline telephone ph contact contacts whats
`)
export const NUMBER_NOUNS = words('numero nro num number')
export const CALLS = words(`
  llamar llamarle llamarlo llamarla llamarles llama llame llamen llamo llamalo llamala telefonear marcar marca timbrar
  escribir escribirle escribirles escribe escribile mensajear contactar ubicar localizar avisar avisarle hablar hablarle
  call phone ring text dial message contact reach whatsapp buzz
`)
/** The person answers at that number. */
export const ANSWERS = words(`
  contesta contestan atiende atienden responde ubica encuentra localiza
  answers answer picks pick get reached reachable reach available
`)
export const SAVES = words(`
  guardar guarda guardo guarde agendar agenda agendo agregar agrega agrego anadir anade anado anotar anota anoto anote
  apuntar apunta apunto apunte registrar registra
  save add store note jot write writing saving adding noting record
`)

export const TITLES = words(`
  dr dra doctor doctora sr sra srta senor senora senorita don dona lic licenciado licenciada ing ingeniero ingeniera arq
  mr mrs ms miss prof profesor profesora professor
`)
export const KIN = words(`
  mama mami madre papa papi padre hijo hija hijos hermano hermana tio tia tios primo prima abuelo abuela abuelos nieto nieta
  sobrino sobrina suegro suegra cunado cunada yerno nuera esposo esposa marido mujer novio novia pareja padrino madrina
  ahijado ahijada comadre compadre familia padres
  mom mum mommy mother dad daddy father son daughter brother sister uncle aunt auntie cousin grandma grandpa grandmother
  grandfather granddad granny nephew niece wife husband girlfriend boyfriend partner fiance fiancee family parents
  stepmother stepfather godfather godmother
`)
export const ROLES = words(`
  electricista plomero plomera gasfitero fontanero pintor pintora carpintero carpintera albanil cerrajero jardinero jardinera
  mecanico mecanica tecnico tecnica veterinario veterinaria dentista medico medica pediatra ginecologo ginecologa psicologo
  psicologa enfermero enfermera abogado abogada contador contadora arquitecto arquitecta maestro maestra profe entrenador
  entrenadora ninera cocinero cocinera costurera modista peluquero peluquera chofer taxista conductor conductora portero
  portera conserje vecino vecina amigo amiga companero companera colega jefe jefa casero casera inquilino inquilina
  dueno duena encargado encargada secretaria secretario asistente cliente clienta proveedor proveedora vendedor vendedora
  chico chica joven senor senora hombre
  electrician plumber painter carpenter handyman locksmith gardener mechanic technician vet dentist doctor pediatrician
  therapist nurse lawyer accountant architect teacher coach trainer nanny babysitter sitter cook tailor hairdresser barber
  driver doorman janitor neighbor neighbour friend coworker colleague boss landlord landlady tenant owner manager secretary
  assistant client customer supplier seller guy girl man woman roommate flatmate agent realtor
`)
/** Shops, services and institutions: their phone isn't the one of a person. */
export const BUSINESSES = words(`
  farmacia banco hotel hostal restaurante restaurant bar cafe cafeteria tienda super supermercado mercado ferreteria panaderia
  carniceria verduleria pizzeria heladeria pasteleria lavanderia tintoreria peluqueria barberia salon spa gimnasio gym clinica
  hospital consultorio laboratorio optica veterinaria escuela colegio universidad instituto academia guarderia jardin iglesia
  parroquia oficina empresa compania agencia inmobiliaria aseguradora seguro seguros taller garage concesionaria
  estacionamiento aeropuerto aerolinea terminal estacion taxi taxis radiotaxi remis policia bomberos ambulancia emergencia
  emergencias urgencias alcaldia municipalidad embajada consulado ministerio juzgado notaria correo mensajeria mudanzas
  soporte recepcion administracion mantenimiento seguridad ventas reservas informes informacion atencion delivery servicio
  servicios condominio club biblioteca teatro cine museo floreria libreria papeleria imprenta kiosco almacen distribuidora
  constructora grua gruas ascensor cabina consultas fundacion asociacion cooperativa comisaria central porteria trabajo pizza sa srl ltda
  pharmacy drugstore bank store shop supermarket grocery bakery butcher restaurant diner coffee bar pub salon barbershop
  laundry cleaners clinic hospital office lab school college university academy daycare church company agency insurance
  garage dealership airport airline station cab police fire ambulance emergency emergencies council embassy consulate court
  post support reception maintenance security sales reservations info information helpline hotline service services
  theater theatre cinema museum library landlords plumbing electric utility utilities inc llc ltd corp co center centre
  work front desk gas water power
`)
/** Endings of trades and services, except in names such as Valeria, Bautista or Concepción. */
export const looksLikeService = (plain: string): boolean =>
  /.{3}(?:eria|ista|cion|logo|loga|tion)$/.test(plain) &&
  !/^(?:valeria|egeria|neria|bautista|batista|evangelista|calista|concepcion|asuncion|encarnacion|ascension|anunciacion|consolacion|visitacion)$/.test(plain)

export const TIMES_ES = words(`
  hoy manana ayer anoche pasado lunes martes miercoles jueves viernes sabado domingo enero febrero marzo abril mayo junio
  julio agosto septiembre setiembre octubre noviembre diciembre semana semanas mes meses ano fin finde tarde noche mediodia
  madrugada temprano hora horas minuto minutos dia dias rato luego despues antes ahora urgente pronto ya proximo proxima
  siguiente primera primero ultima ultimo final finalmente
`)
export const TIMES_EN = words(`
  today tomorrow yesterday tonight monday tuesday wednesday thursday friday saturday sunday january february march april may
  june july august september october november december week weekend weeks month months year morning afternoon evening night
  noon midnight early hour hours minute minutes day days later after before now soon asap next first last then finally
  thing o'clock am pm
`)
/** Months and days that are also names: Julio, April. */
export const NAMES_LIKE_TIMES = words('julio abril domingo april may june august')

const FUNCTION_ES = words(`
  el la los las un una unos unas lo le les me te se nos mi mis tu tus su sus nuestro nuestra este esta esto estos estas ese
  esa eso esos aquel aquella a al de del en con sin por para sobre entre hasta desde hacia y e o u ni que como cuando donde
  si no mas pero porque pues muy tambien solo todo toda todos todas otro otra algo alguien yo ella ellos ellas usted ustedes
  nosotros aqui alla ahi alli es son era fue ser esta estan estar estaba hay habia ha he han hemos tiene tengo tienen tenia
  va voy vamos van dice dijo dio paso cambio vive trabaja viene quiere puede debe hace hacer favor cual quien nuevo nueva
  actual viejo personal nombre senor llama llamado llamada importante gracias hola oye
`)
const FUNCTION_EN = words(`
  the a an this that these those my your his her hers its our their i i'm i'll i've me you he she it we us they them and or
  but nor of to in on at by for with without from about as into over up out off so if when where while because than too also
  just only very is are was were be been has have had do does did can could will would should must may might gave got lives
  works changed says said told called named new old current personal name please there here some any all both each it's
  that's who what which how the's let's thanks hi hey important not no yes
`)
const NOT_NAMES = words(`
  casa trabajo home work cita reunion cena almuerzo desayuno fiesta cumple cumpleanos viaje nota lista pendiente pendientes
  tarea tareas recordar recordatorio comprar pagar traer llevar recoger devolver ir ver hacer pedir preguntar visitar
  meeting appointment dinner lunch breakfast party birthday trip note list reminder remember todo task tasks buy pay bring
  take pick drop meet visit see ask give send make perdida perdidas missed unknown desconocido desconocida caller private privado feliz happy merry navidad christmas total saldo monto precio balance amount price wifi internet router red
  directo directa line linea oficial urgencia hablar plan emails email mail correo direccion address numero number
  english ingles espanol spanish
`)
/** Never a name when written in lowercase, nor at the start of a sentence. */
export const NOT_A_NAME = join(
  FUNCTION_ES, FUNCTION_EN, NOT_NAMES, NEGATIONS, DISCARDED, FORMER, CURRENT, REFERENCES, AMOUNTS, PLACES_WITH_NUMBER,
  QUESTION_WORDS, PHONE_NOUNS, NUMBER_NOUNS, CALLS, ANSWERS, SAVES, KIN, ROLES, BUSINESSES, TIMES_ES, TIMES_EN,
)
/** Between the words of a name: "de la Fuente", "van der Berg". */
export const PARTICLES = words('de del la las los da do dos das di von van der den ter bin ibn al el y')
/**
 * Known places. Those that are also given names, such as Santiago, Victoria or
 * Orlando, are left out: they are people more often.
 */
export const PLACES = words(`
  buenos aires argentina bolivia brasil brazil chile colombia ecuador espana spain mexico paraguay peru uruguay venezuela
  panama nicaragua honduras guatemala cuba canada usa inglaterra england escocia scotland francia france italia italy
  alemania germany portugal europa europe australia japon japan
  cochabamba oruro potosi tarija sucre beni pando chuquisaca cobija montero sacaba quillacollo riberalta yacuiba
  rosario cordoba mendoza salta tucuman montevideo valparaiso arica iquique antofagasta lima cusco cuzco arequipa tacna
  bogota medellin cali cartagena barranquilla quito guayaquil cuenca caracas maracaibo brasilia managua tegucigalpa
  guadalajara monterrey tijuana cancun puebla madrid barcelona sevilla valencia bilbao zaragoza malaga granada toledo
  york jersey london londres manchester liverpool birmingham glasgow edinburgh dublin boston chicago miami houston seattle
  philadelphia detroit atlanta baltimore cleveland sacramento california florida texas arizona nevada oregon ohio michigan
  toronto montreal vancouver ottawa berlin munich lisboa lisbon bruselas brussels amsterdam tokyo
  city ciudad centro downtown
`)
/** The next words name a place, or one never knows: "San Miguel", "Villa Fátima", "Nueva York", "Plaza Murillo". */
export const PLACE_KINDS = words(`
  san santa santo saint villa puerto port ciudad nuevo nueva new fort lake lago mount cerro isla island north south east west
  norte sur plaza parque park barrio zona colonia urbanizacion residencial condominio edificio torre tower galeria pasaje
  provincia departamento municipio
`)
export const IN_A_PLACE = words('en in near calle avenida av plaza barrio zona ciudad street desde')
/** What a sentence says of a person who starts it. */
export const AFTER_SUBJECT = words(`
  me nos se es esta tiene cambio vive trabaja atiende contesta responde dice dejo paso usa llega viene cobra
  puede can gave got is has lives works changed answers left picks says said uses sent told
`)
export const DETERMINERS = words(`
  el la los las un una unos unas mi mis tu tus su sus al del nuestro nuestra the a an my your his her its our their this
  that these those some este esta ese esa
`)

/* Lists. These cues are read only in the language of the note. */

export const CONJUNCTIONS: Record<RuleLanguage, ReadonlySet<string>> = { es: words('y e'), en: words('and plus') }
export const ALTERNATIVES = words('o u or')
export const LINKS: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words('primero segundo tercero luego despues finalmente ultimo tambien ademas entonces final'),
  en: words('first second third then next finally lastly also after that'),
}
/** Prepositions that keep the next words in the same item: "pan con ajo". */
export const PREPOSITIONS: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words('de del con sin para por en a al sobre entre hasta desde'),
  en: words('of with without for in on at to from by about into'),
}
/** After one of these, "y otro" may belong to the same item: "un regalo para Ana y Luis". */
export const SHARED_BY_AND = words('con para por a al sin with for to without about')

/** The verb that follows is applied to each thing of the list: "comprar pan, leche y huevos". */
export const VERBS_WITH_THINGS: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words(`
    comprar compra compren traer trae traigan llevar conseguir consigue empacar empaquetar pedir pide encargar hacer preparar
    cocinar hornear pagar paga lavar limpiar buscar busca recoger recoge retirar imprimir revisar meter poner sacar agarrar
    coger reponer renovar cortar vender regalar pintar arreglar reparar enviar mandar leer estudiar planchar guardar cambiar
    ordenar juntar necesitar alistar presentar entregar devolver tomar comprame compranos compreme traeme traenos traigame
  `),
  en: words(`
    buy get grab bring take pack order pick make cook prepare bake pay wash clean print renew check find collect fetch sell
    do paint fix repair send mail read study replace restock return iron carry gather submit need purchase
  `),
}
/** The things one buys or carries: enough to start a list after a comma. */
export const ACQUIRES: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words('comprar compra compren traer trae traigan llevar conseguir consigue pedir encargar recoger buscar empacar comprame compranos compreme traeme traenos traigame'),
  en: words('buy get grab bring pack order purchase'),
}
/** English doesn't mark its verbs, so the usual ones of a task are listed. */
export const VERBS_EN = join(VERBS_WITH_THINGS.en, words(`
  call phone ring text email write reply answer ask tell give go stop run swing head drop leave put turn switch set fill
  empty move throw feed water walk vacuum mop sweep dust fold hang tidy organize organise sort trim mow plant refill charge
  update install uninstall download upload back confirm cancel book schedule reschedule register sign finish start review
  plan visit meet see remind borrow lend measure add remove practice practise invite congratulate thank close open lock
  unlock wrap cut deliver hand change apply file fax scan copy backup defrost marinate freeze boil chop peel mix pull push
  look watch learn work exercise train stretch talk speak discuss prepare let try use wake dress help host decorate assemble
  build hire notify contact pass swap shred recycle donate rent shop wipe scrub rinse unpack load unload dry pump refuel
  reserve rest drink eat sleep research tune service inspect test order do hem mend sew
`))
/** Not a verb when it ends a name: "take out", "turn off". */
export const VERB_PARTICLES = words('up out off down back over in on away')

/** Infinitives are the tasks of Spanish: "llamar", "devolverle". */
export const isInfinitive = (plain: string): boolean =>
  !plain.endsWith('ernos') &&
  /^(?:ir|irme|dar|ver|ser|(?=.{4})[a-z]+[aei]r(?:me|se|le|les|lo|la|los|las|nos|selo|sela|melo|mela)?)$/.test(plain) &&
  !NOT_INFINITIVES.has(plain)
const NOT_INFINITIVES = words(`
  azucar hogar lugar celular regular irregular singular solar escolar familiar militar pilar altar collar dolar nectar
  ejemplar calamar paladar pulgar radar polar popular similar particular titular circular auxiliar molar vulgar lunar ajuar
  caviar bazar estelar manjar billar pinar olivar ayer mujer taller alquiler caracter lider placer super primer tercer
  cualquier alfiler chofer cancer poster laser flyer burger router cuer chequer elixir souvenir porvenir menhir faquir
  omar oscar cesar edgar gaspar baltasar javier walter esther ester xavier roger peter alexander jennifer heber vladimir
  casimir bolivar salazar aguilar escobar tovar villar cuellar gibraltar melchor carla carlos perla charla charlas perlas
  merlo merla duerme firme enferme alarme desarme  ajedrez escarla karla karlos marla marlo burger tender
  tupper blazer cutter under over master water buffer super server hacker
`)
/** The infinitive after these belongs to another verb or isn't a task. */
export const BEFORE_OTHER_INFINITIVE = words(`
  para de sin al por a en con que hasta puede puedo pueden podemos podria quiere quieren sabe saben suele suelen gusta gustan
  encanta encantan prefiere prefieren logro logre pude pudo pudimos intento dejo dejar hizo hace mande mando
`)
export const PREFERENCES = words(`
  gusta gustan encanta encantan odia odio prefiere prefieren prefiero adora adoro disfruta
  like likes love loves enjoy enjoys hate hates prefer prefers favorite favourite favorito favorita favoritos favoritas
`)

/** Someone has to do or needs what follows. */
export const DUTIES: Record<RuleLanguage, readonly (readonly string[])[]> = {
  es: [
    'tengo que', 'tenemos que', 'tiene que', 'tienen que', 'tenes que', 'tienes que', 'hay que', 'habra que', 'habria que',
    'debo de', 'debo', 'debemos', 'deberia', 'deberiamos', 'toca', 'voy a', 'vamos a', 'quiero', 'queremos', 'quisiera',
    'acordarme de', 'acordarse de', 'acordarnos de', 'acordate de', 'acuerdate de', 'recordar', 'recordarme', 'recuerdame',
    'recordame', 'recuerda', 'recuerden', 'olvidar', 'olvidarme de', 'olvidarse de', 'olvidarnos de', 'olvides', 'olvide',
    'olviden', 'olvidar de', 'olvides de', 'olvide de', 'olviden de', 'pendiente', 'pendientes',
  ].map((phrase) => phrase.split(' ')),
  en: [
    'have to', 'has to', 'got to', 'gotta', 'need to', 'needs to', 'must', 'should', 'supposed to', 'remember to', 'forget to',
    'forget', 'going to', 'gonna', 'want to', 'sure to', "let's", "i'll", "we'll", 'i will', 'we will', 'remind me to', 'please',
    'time to',
  ].map((phrase) => phrase.split(' ')),
}
/** Things, without a verb, can follow these: "faltan velas y globos". */
export const LACKS: Record<RuleLanguage, readonly (readonly string[])[]> = {
  es: ['necesito', 'necesitamos', 'hace falta', 'hacen falta', 'falta', 'faltan', 'olvidar', 'olvides',
    'recordar', 'olviden', 'olvidar de', 'olvidarme de', 'olvidarnos de', 'olvidarse de', 'olvides de', 'olvide de', 'olviden de'].map((phrase) => phrase.split(' ')),
  en: ['need', 'still missing', 'are missing', "i'm missing", "we're missing", 'forget', 'remember'].map((phrase) => phrase.split(' ')),
}
/** What ran out has to be bought, if it is something one buys. */
export const USED_UP: Record<RuleLanguage, readonly (readonly string[])[]> = {
  es: ['se acabo', 'se acabaron', 'se termino', 'se terminaron', 'quedamos sin', 'quede sin', 'ya no queda', 'ya no quedan'].map((phrase) => phrase.split(' ')),
  en: ["we're out of", "i'm out of", 'we are out of', 'i am out of', 'almost out of', 'running out of', 'running low on', 'low on'].map((phrase) => phrase.split(' ')),
}
/** "Mañana compro pan y leche" is a plan; without the day it would be a habit. */
export const PLANS_ES = words('compro compramos llevo llevamos traigo traemos pago pagamos preparo preparamos cocino cocinamos')
/** Someone asks for some things: a list only if the note then says to bring them. */
export const REQUESTS = words(`
  pide piden exigen exige solicitan solicita requieren requiere asks ask requires require wants want
`)
export const BRINGS = words('llevar traer presentar entregar bring take carry submit')
export const EVERYTHING = words('dos ambos ambas todo todos todas tres cuatro ellos both all everything them those')

/** They say where the things of the list are bought. */
export const STORES = words(`
  farmacia super supermercado mercado mercadito feria tienda ferreteria panaderia carniceria verduleria fruteria pescaderia
  libreria papeleria kiosco quiosco almacen bodega minimarket hiper despensa abarrotes bazar
  pharmacy drugstore supermarket market store grocery groceries bakery butcher deli shop hardware stationery mall greengrocer
`)
export const LIST_NAMES = words(`
  lista pendientes pendiente compras compra tareas tarea mandados recados encargos quehaceres equipaje maleta mochila
  list todo todos chores errands shopping checklist packing tasks task purchases suitcase backpack luggage
`)
export const EVENTS = words(`
  cumple cumpleanos fiesta viaje mudanza cena almuerzo desayuno merienda asado parrillada picnic boda navidad
  campamento camping paseo excursion reunion playa evento bautizo graduacion piscina
  birthday party trip move moving dinner lunch breakfast barbecue bbq cookout picnic wedding christmas thanksgiving camping
  camp hike beach event vacation holiday holidays baptism graduation pool potluck
`)
export const PAST_TIMES = words('ayer anoche anteayer pasado pasada yesterday last ago')
/** They aren't names, although dictation writes them the same: "llamó", "dialed". */
export const looksLikePast = ({ lower }: { lower: string }): boolean =>
  isPastInSpanish({ lower }) || /.{2}(?:ó|ed)$/.test(lower) && !/^(?:jos|andr|ren|sal)|^(?:al|wil|man)?fred$|^(?:jared|ahmed|mohamed|mohammed|muhammed|hamed|khaled|saeed|waleed|reed)$/.test(lower)
/** It is already done. Regular forms are recognised by their ending. */
export const DONE = words(`
  hice hicimos hizo hicieron fui fuimos fue fueron traje trajimos trajo trajeron tuve tuvimos puse pusimos dimos di vi vimos
  pude pudimos hecho hecha hechas listo  comprado comprada comprados compradas pagado pagada pagados terminado terminada
  terminamos logramos compramos llevamos pagamos cocinamos conseguimos dejamos
  did bought went got made took had paid brought ate cooked saw finished done completed managed packed ordered already found
`)
/** First person of the past: "compré". Not "café". */
export const isPastInSpanish = ({ lower }: { lower: string }): boolean =>
  /^.{2,}(?:é|aron|ieron)$/.test(lower) && !/^(?:café|bebé|puré|josé|rené|tomé|comité|porqué|chalé|paté|consomé|carné|bufé|andré|noé|salomé|bidé|canapé|tupé)$/.test(lower)

export const GOES: Record<RuleLanguage, ReadonlySet<string>> = {
  es: words('pasar ir correr bajar salir volver'),
  en: words('stop go run swing head pop drop'),
}
export const TIME_UNITS = words(`
  dia dias semana semanas mes meses ano anos hora horas minuto minutos day days week weeks month months year years hour
  hours minute minutes
`)
export const PRONOUNS = words('me us him her them it nos le les lo la')
/** What comes after them explains the list. */
export const EXPLANATIONS = words(`
  porque pues cuando mientras antes despues aunque because since before after when while until so unless
`)

export const QUANTITIES = words(`
  un una unos unas uno dos tres cuatro cinco seis siete ocho nueve diez doce quince veinte medio media varios varias algunos
  algunas mas otro otra otros otras poco pocos bastante doble
  a an one two three four five six seven eight nine ten eleven twelve fifteen twenty half some several few many more another
  extra double
`)
export const UNITS = words(`
  kilo kilos kg gramo gramos g gr litro litros l ml docena docenas lata latas botella botellas caja cajas paquete paquetes
  bolsa bolsas rollo rollos frasco frascos sobre sobres barra barras metro metros cm galon galones taza tazas cucharada
  pizca libra libras par pares bidon tarro
  pound pounds lb lbs ounce ounces oz gram grams liter liters litre litres quart quarts gallon gallons pint pints dozen dozens
  can cans bottle bottles box boxes pack packs bag bags roll rolls jar jars cup cups pinch tablespoon teaspoon loaf loaves
  bunch pair pairs carton cartons stick sticks
`)
/** Words that don't end an item, when nobody wrote the commas: "colored | pencils", "olive | oil". */
export const MODIFIERS_EN = words(`
  colored coloured red blue green yellow white black brown pink purple orange gray grey big small large little new old fresh
  frozen dried whole brown sweet hot cold olive vegetable sunflower peanut almond coconut oat soy skim apple orange lemon
  tomato chicken beef pork ground garlic onion toilet paper plastic wooden dish laundry fabric hand face body bath trash
  garbage light flash sleeping ice cream baby dog cat birthday wrapping aluminum tin rubbing sun cutting baking canned sour
  cottage bell rubber duct masking first extra clean spare electric water sparkling black tooth bar printer lunch
`)
export const isModifierInSpanish = (plain: string): boolean =>
  MODIFIERS_ES.has(plain) || /.{3}(?:ic[oa]s?|ad[oa]s?|os[oa]s?|ibles?|ables?|antes?)$/.test(plain)
const MODIFIERS_ES = words(`
  rojo roja rojos rojas azul azules verde verdes amarillo amarilla blanco blanca blancos blancas negro negra negros negras gris
  grises rosa marron grande grandes chico chica chicos chicas pequeno pequena pequenos pequenas nuevo nueva nuevos nuevas
  fresco fresca frescos frescas integral integrales natural naturales dulce dulces frio fria caliente extra light virgen
  vegetal entera entero largo larga corto corta grueso gruesa fino fina molida molido seco seca secos secas crudo cruda
  limpio limpia usado barato barata rallado cherry sanitario sanitaria
`)
/** They look like modifiers but are things: "pescado", "arándanos". */
export const THINGS_LIKE_MODIFIERS = words(`
  pescado pescados ensalada ensaladas helado helados mercado limonada empanada empanadas tostada tostadas mermelada
  guante guantes almohada almohadas frazada frazadas desinfectante desodorante diamante medico
  cable cables sable fisica quimica musica ceramica
`)
