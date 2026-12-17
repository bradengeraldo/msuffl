// ===================== LIVE MARKET VALUES =====================
// Refreshes the player values behind the Trade Analyzer and the Rosters page on every page load.
// Must load BEFORE app.js, which calls MSU_MARKET.start().
//
// Sources, first one that works wins:
//   1. FantasyCalc (1QB, 12 teams, PPR; from real trades, browser may reuse a copy for ~20 min)
//   2. DynastyProcess (FantasyPros-ranking based, updated weekly, hosted on GitHub)
//   3. the last good copy this browser saved
//   4. SNAPSHOT below (DynastyProcess, 2026-12-11)
//
// PRESEASON BLEND. Live values are mixed with the latest draft-season values, 65% FantasyPros
// draft rankings + 35% ESPN auction values. 2026's set is built in (PRESEASON_2026, the August
// values). From March on, every load looks for the new season's set and switches to it as
// soon as either site publishes one; nothing to edit by hand. preWeight() sets the mix: heavy
// in draft season, fading to 30% by mid-December as it ages.
//
// How a feed becomes MSUFFL dollars: the feed only decides the ORDER of players at each
// position. The dollars come from LADDER, the league's own keeper-inflated price scale: the
// RB ranked 5th gets the 5th RB price. So the total value at each position never drifts.
// ADP and the 0-100 dynasty score work the same way off ADP_LADDER and VAL_LADDER.
// Kickers and defenses are in no feed and keep their values from app.js.
window.MSU_MARKET = (function () {
  const FC_URL = 'https://api.fantasycalc.com/values/current?isDynasty=true&numQbs=1&numTeams=12&ppr=1';
  const DP_URL = 'https://raw.githubusercontent.com/dynastyprocess/data/master/files/values-players.csv';
  const CACHE_KEY = 'msuffl_market_v1';
  const TIMEOUT_MS = 8000;
  const MIN_PLAYERS = 150;   // fewer than this means the feed is broken; don't use it
  const POS = ['QB', 'RB', 'WR', 'TE'];
  const LADDER = {"QB":[25,17,15.1,14.3,12.8,12.5,9,8.5,8.2,8.1,7.7,6.5,6,5.6,4.6,3,2.8,2.6,2.5,1.3,0.7,0.7,0.3,0.3,0.3,0.3,0.3,0.3,0.3,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0,0,0],"RB":[80,79.3,72.5,64,59.5,58.3,51,50.3,48.2,47,46,42.6,39.4,37.5,35.7,34.1,30.9,26.6,25.5,25.3,23.7,23.5,21.3,20.7,20.2,17.1,16.7,16.1,15.8,14.4,14,13.4,12.1,11.3,11,10.3,10.2,10.1,9.9,9.5,8.2,7.6,7.6,7.3,6.5,6.3,5.2,4.3,4.1,3.7,3.7,3.5,2.7,2.5,2.4,2.3,2,1.9,1.8,1.3,1.2,1,0.8,0.8,0.7,0.6,0.5,0.5,0.5,0.3,0.3,0.3,0.3,0.3,0.2,0.2,0.2,0.2,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"WR":[80.7,78.3,77.1,64.7,60.7,59.2,58.7,53.2,49.7,49.2,48.4,38.7,38.6,34,26.6,24.3,22.5,22.5,22.2,20.9,19.8,19.3,17.9,17.3,15,14.3,13.9,13.5,12.8,12.3,11.3,11.3,10.9,9.6,8.7,8.5,8.5,8.1,7.4,7.1,7.1,7,6.7,6.5,6.5,6.2,5.8,5.1,5.1,4.6,4.1,3.6,3.3,3.1,3.1,2.7,2.7,2.6,2.6,2.6,2.6,2.5,2.5,2.5,2.5,2.3,2.2,2.1,2.1,2.1,2,0.8,0.7,0.7,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.4,0.3,0.3,0.3,0.3,0.3,0.3,0.3,0.3,0.3,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"TE":[30,28,16.5,15.1,13.2,13.1,12.7,11.3,10.5,8.9,8.7,6.2,4.8,4.7,4.5,4.2,3.6,3.3,2.5,2.3,2.1,1,0.9,0.8,0.5,0.5,0.4,0.2,0.2,0.2,0.1,0.1,0.1,0.1,0.1,0.1,0,0,0,0]};
  const ADP_LADDER = [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91,92,93,94,95,96,98,99,100,101,102,103,104,105,106,107,108,109,110,111,112,115,116,117,118,120,121,123,125,126,128,129,130,131,133,134,135,137,138,139,142,143,144,145,146,147,148,159,160,162,165];
  const VAL_LADDER = [95,95,95,90,90,90,90,86,84,84,81,78,76,76,76,76,73,73,73,73,73,73,70,68,68,66,64,64,64,64,64,64,64,64,64,62,62,62,61,61,61,61,61,61,61,61,61,61,61,60,60,60,58,58,56,56,56,56,56,56,56,56,53,53,53,53,53,53,53,53,53,53,53,53,53,53,53,53,53,52,52,52,52,52,52,52,52,50,50,50,50,50,47,47,47,47,44,41,41,41,40,40,40,40,38,38,38,38,38,38,38,38,38,38,36,36,36,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,28,28,28,28,28,24,24,24,22,18];
  // normalized name -> [market $, ADP]
  const PRESEASON_2026 = {"bijanrobinson":[79.3,1],"jahmyrgibbs":[80,2],"jamarrchase":[78.3,3],"pukanacua":[80.7,4],"jaxonsmithnjigba":[77.1,5],"christianmccaffrey":[72.5,6],"ceedeelamb":[59.2,7],"amonrastbrown":[64.7,8],"jonathantaylor":[64,9],"justinjefferson":[58.7,10],"jamescook":[58.3,11],"devonachane":[59.5,12],"ashtonjeanty":[50.3,13],"drakelondon":[60.7,14],"maliknabers":[38.6,15],"treymcbride":[30,16],"omarionhampton":[39.4,17],"saquonbarkley":[48.2,18],"nicocollins":[49.7,19],"brockbowers":[28,20],"rasheerice":[53.2,21],"chasebrown":[47,22],"georgepickens":[38.7,23],"chrisolave":[48.4,24],"kennethwalker":[46,25],"joshallen":[25,26],"jeremiyahlove":[42.6,27],"ajbrown":[49.2,28],"lamarjackson":[17,29],"joshjacobs":[37.5,30],"tetairoamcmillan":[24.3,31],"derrickhenry":[51,32],"teehiggins":[22.5,33],"garrettwilson":[34,34],"drakemaye":[14.3,35],"colstonloveland":[16.5,36],"breecehall":[35.7,37],"davanteadams":[22.2,38],"kyrenwilliams":[34.1,39],"zayflowers":[26.6,40],"laddmcconkey":[19.8,41],"buckyirving":[26.6,42],"travisetienne":[25.5,43],"javontewilliams":[30.9,44],"lutherburden":[13.5,45],"devontasmith":[22.5,46],"terrymclaurin":[17.3,47],"joeburrow":[12.5,48],"jamesonwilliams":[19.3,49],"jaylenwaddle":[17.9,50],"jaydendaniels":[15.1,51],"treveyonhenderson":[20.2,52],"emekaegbuka":[20.9,53],"camskattebo":[25.3,54],"mikeevans":[13.9,55],"christianwatson":[10.9,56],"dandreswift":[23.5,57],"jalenhurts":[12.8,58],"quinshonjudkins":[23.7,59],"rjharvey":[9.9,60],"tuckerkraft":[11.3,61],"davidmontgomery":[21.3,62],"romeodunze":[14.3,63],"bhayshultuten":[20.7,64],"tylerwarren":[15.1,65],"djmoore":[15,66],"haroldfannin":[13.2,67],"jaylenwarren":[15.8,68],"courtlandsutton":[12.8,69],"carnelltate":[8.7,70],"jaxsondart":[9,71],"dkmetcalf":[11.3,72],"marvinharrison":[12.3,73],"justinherbert":[6,74],"calebwilliams":[5.6,75],"makailemon":[3.1,76],"alecpierce":[11.3,77],"kylemonangai":[10.2,78],"ricodowdle":[14.4,79],"rhamondrestevenson":[16.7,80],"trevorlawrence":[8.1,81],"chrisgodwin":[4.1,82],"brianthomas":[8.5,83],"jordyntyson":[3.3,84],"samlaporta":[13.1,85],"dakprescott":[8.2,86],"kylepitts":[12.7,87],"chubahubbard":[13.4,88],"blakecorum":[7.6,89],"michaelwilson":[7.4,90],"jakobimeyers":[7,91],"rickypearsall":[8.5,92],"tonypollard":[16.1,93],"patrickmahomes":[7.7,94],"brockpurdy":[8.5,95],"jordanaddison":[7.1,96],"tylerallgeier":[3.5,200],"michaelpittman":[8.1,98],"bonix":[6.5,99],"wandalerobinson":[6.5,100],"matthewstafford":[4.6,101],"parkerwashington":[9.6,102],"aaronjones":[12.1,103],"daltonkincaid":[4.7,104],"jkdobbins":[14,105],"orondegadsden":[0.8,106],"quentinjohnston":[5.1,107],"zachcharbonnet":[7.6,108],"jacorycroskeymerritt":[10.1,109],"jakeferguson":[4.5,110],"jamesconner":[1.2,111],"woodymarks":[7.3,112],"jordanlove":[0.7,200],"jaredgoff":[3,200],"dallasgoedert":[10.5,115],"kylermurray":[2.6,116],"stefondiggs":[3.6,117],"kennethgainwell":[10.3,118],"jaydenhiggins":[2.5,200],"jaydenreed":[5.8,120],"jauanjennings":[0.8,121],"malikwillis":[1.3,200],"bakermayfield":[2.5,123],"joshdowns":[4.6,200],"khalilshakir":[7.1,125],"jordanmason":[8.2,126],"tylershough":[2.8,200],"traviskelce":[8.7,128],"tyronetracy":[2,129],"rachaadwhite":[9.5,130],"alvinkamara":[5.2,131],"xavierworthy":[6.2,200],"braelonallen":[1.9,133],"juwanjohnson":[2.3,134],"jadarianprice":[17.1,135],"isaiahlikely":[4.2,200],"romeodoubs":[2.7,137],"hunterhenry":[3.6,138],"dylansampson":[1.8,139],"cjstroud":[0.3,200],"jalencoker":[2.6,200],"travishunter":[3.1,142],"tyjaespears":[6.3,143],"brentonstrange":[2.1,144],"deebosamuel":[5.1,145],"georgekittle":[8.9,146],"isiahpacheco":[6.5,147],"brandonaiyuk":[6.7,148],"treybenson":[2.5,200],"keatonmitchell":[2.7,200],"matthewgolden":[6.5,200],"chrisrodriguez":[3.7,200],"tyreekhill":[2.5,200],"samdarnold":[0.2,200],"jerryjeudy":[2.1,200],"tankbigsby":[2.3,200],"jonahcoleman":[4.3,200],"denzelboston":[2.7,159],"brianrobinson":[3.7,160],"rashidshaheed":[2.5,200],"markandrews":[6.2,162],"adonaimitchell":[2.6,200],"emmettjohnson":[0.3,200],"jonathonbrooks":[11.3,165],"bryceyoung":[0.3,200],"kayshonboutte":[0.3,200],"emanuelwilson":[0.1,200],"chimeredike":[0.5,200],"omarcooper":[0.7,200],"kenyonsadiq":[4.8,200],"mikewashington":[0.8,200],"camward":[0.3,200],"daltonschultz":[0.4,200],"troyfranklin":[0.5,200],"jalenmcmillan":[2.1,200],"kimanividal":[0.3,200],"jaylinnoel":[0.3,200],"treharris":[0.3,200],"elicayomanor":[0.5,200],"patbryant":[0.5,200],"isaacteslaa":[0.5,200],"kalebjohnson":[0.5,200],"seantucker":[0.2,200],"ajbarner":[0.2,200],"jaylenwright":[0.2,200],"tretucker":[2.1,200],"ryanflournoy":[0.3,200],"tjhockenson":[0.9,200],"kcconcepcion":[2.6,200],"terranceferguson":[3.3,200],"darnellmooney":[2.3,200],"nicholassingleton":[0.2,200],"chigokonkwo":[0.2,200],"calvinridley":[2.2,200],"kylewilliams":[0.5,200],"jacobybrissett":[0.2,200],"raydavis":[4.1,200],"danieljones":[0.7,200],"devinneal":[0.5,200],"masontaylor":[0.5,200],"dontayvionwicks":[0.2,200],"tankdell":[2.6,200],"elistowers":[1,200],"joemixon":[11,230],"kendremiller":[0.5,200],"keoncoleman":[0.2,200],"kaytronallen":[0.3,200],"rashodbateman":[0.2,200],"davidnjoku":[0.2,200],"mackhollins":[0,200],"marvinmims":[0.3,200],"fernandomendoza":[0.3,200],"toryhorton":[2.5,200],"olliegordon":[0.1,200],"najeeharris":[0.2,200],"gunnarhelm":[0.1,200],"isaiahdavis":[0.1,200],"xavierlegette":[0.2,200],"chrisbell":[0.4,200],"chrisbrazzell":[0.5,200],"elijahsarratt":[0.5,200],"cooperkupp":[0.5,200],"theojohnson":[2.5,200],"brashardsmith":[0,200],"patfreiermuth":[0.1,200],"colbyparkinson":[0,200],"tyjohnson":[1,200],"cadeotton":[0.1,200],"michaelpenix":[0.3,200],"keenanallen":[0.3,200],"isaacguerendo":[0.3,200],"zachariahbranch":[0.3,200],"jaleelmclaughlin":[0,200],"jjmccarthy":[0.3,200],"dariusslayton":[0.2,200],"malachifields":[2,200],"isaiahbond":[0.5,200],"devaughnvele":[0.2,200],"germiebernard":[0.3,200],"jeromeford":[0,200],"christiankirk":[0.7,200],"malikwashington":[0.2,200],"malikdavis":[0,200],"djgiddens":[0.1,200],"demondclaiborne":[0.1,200],"andreiiosivas":[0,200],"shedeursanders":[0.3,200],"evanengram":[0.5,200],"jackbech":[0,200],"tyquanthornton":[0.2,200],"konatamumpfield":[0,200],"georgeholani":[0.1,200],"jaydonblue":[0.1,200],"bamknight":[0,200],"jalennailor":[0.2,200],"hollywoodbrown":[0,200],"audricestime":[0,200],"calvinaustin":[0,200],"jordanjames":[0.6,200],"lequintallen":[0.1,200],"jaketonges":[0.1,200],"justicehill":[2.4,298],"devinsingletary":[0,200],"jarquezhunter":[0,200],"lukemccaffrey":[0,200],"marshawnlloyd":[0.1,200],"chrisbrooks":[0.1,200],"emaridemercado":[0.8,200],"genosmith":[0.2,200],"gregdulcich":[0.1,200],"mikegesicki":[0.1,200],"cedrictillman":[0.5,200],"aaronrodgers":[0.2,200],"trevoretienne":[0,200],"tuatagovailoa":[0.2,200],"samajeperine":[1.3,200],"kareemhunt":[0,200],"macjones":[0.2,200],"dontethornton":[0,200],"jalenroyals":[0,200],"johnbates":[0,200],"tedhurst":[0.5,200],"tysimpson":[0,200],"tahjbrooks":[0.1,200],"tezjohnson":[0,200],"nickchubb":[0.3,200],"michaelcarter":[0,200],"deshaunwatson":[0.2,200],"willshipley":[0.1,200],"tylerhigbee":[0,200],"olamidezaccheaus":[0,200],"johnmetchie":[0,200],"joshuapalmer":[0,200],"jaylinlane":[0,200],"demariodouglas":[0,200],"antoniowilliams":[0.3,200],"kirkcousins":[0.2,200],"xavierhutchinson":[0,200],"skylerbell":[0.5,200],"adamrandall":[0.1,200],"noahgray":[0,200],"austinekeler":[0.7,200],"justinfields":[0.2,200],"anthonyrichardson":[0,200],"sethmcgowan":[0,200],"joemilton":[0,200],"dameonpierce":[0,200],"antoniogibson":[0,200],"raheimsanders":[0,200],"savionwilliams":[0,200],"jawharjordan":[0,200],"treylonburks":[0,200]};
  const SNAPSHOT_DATE = '2026-12-11';
  // [name, pos, team, age, dynasty value]
  const SNAPSHOT = [
["Jaxon Smith-Njigba","WR","SEA",24.8,10256],
["Ja'Marr Chase","WR","CIN",26.8,10018],
["Bijan Robinson","RB","ATL",24.9,9580],
["Jahmyr Gibbs","RB","DET",24.7,9380],
["Amon-Ra St. Brown","WR","DET",27.1,9270],
["CeeDee Lamb","WR","DAL",27.7,9184],
["Justin Jefferson","WR","MIN",27.5,8619],
["Puka Nacua","WR","LAR",25.5,8439],
["Kenneth Walker III","RB","KC",26.1,8439],
["Malik Nabers","WR","NYG",23.4,8243],
["Ashton Jeanty","RB","LV",23,7864],
["Jeremiyah Love","RB","ARI",21.5,7864],
["James Cook III","RB","BUF",27.2,7646],
["Drake London","WR","ATL",25.4,7433],
["Josh Allen","QB","BUF",30.6,6846],
["Chris Olave","WR","NO",26.5,6814],
["Tetairoa McMillan","WR","CAR",23.7,6261],
["Brock Bowers","TE","LV",24,6188],
["Trey McBride","TE","ARI",27.1,6059],
["Garrett Wilson","WR","NYJ",26.4,5988],
["Carnell Tate","WR","TEN",21.9,5876],
["Jonathan Taylor","RB","IND",27.9,5794],
["Breece Hall","RB","NYJ",25.5,5753],
["Nico Collins","WR","HOU",27.7,5620],
["Zay Flowers","WR","BAL",26.2,5541],
["Luther Burden III","WR","CHI",23,5502],
["Drake Maye","QB","NE",24.3,5438],
["Matthew Golden","WR","GB",23.4,5412],
["Parker Washington","WR","JAC",24.7,5287],
["De'Von Achane","RB","MIA",25.2,5237],
["Bucky Irving","RB","TB",24.3,4835],
["Christian Watson","WR","GB",27.6,4812],
["Colston Loveland","TE","CHI",22.7,4723],
["DeVonta Smith","WR","PHI",28.1,4712],
["George Pickens","WR","DAL",25.8,4570],
["Bhayshul Tuten","RB","JAC",23.8,4559],
["Joe Burrow","QB","CIN",30,4538],
["Christian McCaffrey","RB","SF",30.5,4516],
["Patrick Mahomes II","QB","KC",31.2,4350],
["Caleb Williams","QB","CHI",25.1,4179],
["Tee Higgins","WR","CIN",27.9,4140],
["Emeka Egbuka","WR","TB",24.2,4006],
["Lamar Jackson","QB","BAL",29.9,3950],
["Rome Odunze","WR","CHI",24.5,3922],
["Sam LaPorta","TE","DET",25.9,3796],
["Jordyn Tyson","WR","NO",22.3,3630],
["Brock Purdy","QB","SF",27,3504],
["Trevor Lawrence","QB","JAC",27.2,3479],
["Jayden Daniels","QB","WAS",26,3359],
["Jameson Williams","WR","DET",25.7,3343],
["KC Concepcion Jr.","WR","CLE",22.2,3335],
["C.J. Stroud","QB","HOU",25.2,3328],
["Tyler Warren","TE","IND",24.6,3152],
["Omarion Hampton","RB","LAC",23.7,3036],
["Javonte Williams","RB","DAL",26.6,2987],
["Jaylen Waddle","WR","DEN",28,2980],
["Harold Fannin Jr.","TE","CLE",22.4,2897],
["Kyren Williams","RB","LAR",26.3,2849],
["Tucker Kraft","TE","GB",26.1,2829],
["A.J. Brown","WR","NE",29.4,2796],
["Isaiah Likely","TE","NYG",26.6,2764],
["Chase Brown","RB","CIN",26.7,2674],
["Jalen Hurts","QB","PHI",28.3,2668],
["Ladd McConkey","WR","LAC",25.1,2606],
["Jordan Love","QB","GB",28.1,2564],
["Denzel Boston","WR","CLE",23,2486],
["Dalton Kincaid","TE","BUF",27.1,2412],
["Makai Lemon","WR","PHI",22.5,2406],
["Saquon Barkley","RB","PHI",29.8,2323],
["Rashee Rice","WR","KC",26.6,2295],
["D'Andre Swift","RB","CHI",27.9,2269],
["Kyle Pitts Sr.","TE","ATL",26.2,2269],
["DJ Moore","WR","BUF",29.7,2247],
["Jonah Coleman","RB","DEN",23.3,2226],
["Quinshon Judkins","RB","CLE",23.1,2149],
["Chuba Hubbard","RB","CAR",27.5,1836],
["Dak Prescott","QB","DAL",33.4,1815],
["DK Metcalf","WR","PIT",29,1810],
["Travis Etienne Jr.","RB","NO",27.9,1798],
["Blake Corum","RB","LAR",26,1789],
["Jalen Coker","WR","CAR",25.1,1789],
["George Kittle","TE","SF",33.2,1740],
["Omar Cooper Jr.","WR","NYJ",23,1667],
["Kenyon Sadiq","TE","NYJ",21.8,1554],
["Jaylen Warren","RB","PIT",28.1,1504],
["Jadarian Price","RB","SEA",23.2,1500],
["Michael Wilson","WR","ARI",26.8,1452],
["Josh Downs","WR","KC",0,1435],
["Fernando Mendoza","QB","LV",23.2,1401],
["Jared Goff","QB","DET",32.2,1369],
["Derrick Henry","RB","BAL",32.9,1273],
["Antonio Williams","WR","WAS",22.4,1194],
["Marvin Harrison Jr.","WR","HOU",0,1186],
["Brian Thomas Jr.","WR","JAC",24.2,1175],
["Cam Skattebo","RB","NYG",24.8,1167],
["De'Zhaun Stribling","WR","SF",24,1140],
["Alec Pierce","WR","IND",26.6,1045],
["TreVeyon Henderson","RB","NE",24.1,1020],
["Jordan Addison","WR","MIN",24.9,1006],
["Jaxson Dart","QB","NYG",23.6,985],
["Mike Evans","WR","SF",33.3,985],
["Davante Adams","WR","LAR",34,983],
["Zach Charbonnet","RB","SEA",25.9,960],
["Michael Pittman Jr.","WR","PIT",29.2,920],
["Bo Nix","QB","DEN",26.8,905],
["Justin Herbert","QB","LAC",28.8,897],
["Brenton Strange","TE","JAC",26,870],
["Caleb Douglas","WR","MIA",23.3,864],
["Kyle Monangai","RB","CHI",24.5,840],
["T.J. Hockenson","TE","MIN",29.4,773],
["Tyler Shough","QB","NO",27.2,692],
["Terrance Ferguson","TE","LAR",23.8,680],
["Tank Dell","WR","HOU",27.1,673],
["Bryce Young","QB","CAR",25.4,653],
["Josh Jacobs","RB","GB",28.8,645],
["Braelon Allen","RB","NYJ",22.9,645],
["Jayden Higgins","WR","HOU",24,638],
["Terry McLaurin","WR","WAS",31.2,630],
["Adonai Mitchell","WR","NYJ",24.2,621],
["Emmett Johnson","RB","KC",23.2,616],
["Chris Bell","WR","MIA",22.5,608],
["Germie Bernard","WR","PIT",23,601],
["Jonathon Brooks","RB","CAR",23.4,578],
["Cam Ward","QB","TEN",24.5,559],
["Jakobi Meyers","WR","JAC",30.1,550],
["Malachi Fields","WR","NYG",23.3,547],
["Wan'Dale Robinson","WR","TEN",25.9,533],
["Rhamondre Stevenson","RB","NE",28.8,527],
["Eli Raridon","TE","NE",22.8,487],
["Chig Okonkwo","TE","WAS",27.3,469],
["Tony Pollard","RB","TEN",29.6,454],
["Eli Stowers","TE","PHI",23.7,453],
["Stefon Diggs","WR","WAS",33,448],
["Baker Mayfield","QB","TB",31.7,438],
["Khalil Shakir","WR","BUF",26.9,417],
["Ja'Kobi Lane","WR","BAL",22.3,410],
["Xavier Worthy","WR","KC",23.6,405],
["Pat Bryant","WR","DEN",24,405],
["Romeo Doubs","WR","NE",26.7,393],
["Ollie Gordon II","RB","MIA",22.9,387],
["Sam Darnold","QB","SEA",29.5,387],
["Anthony Richardson Sr.","QB","IND",24.6,376],
["Quentin Johnston","WR","LAC",25.3,369],
["Dallas Goedert","TE","PHI",31.9,369],
["RJ Harvey","RB","DEN",25.8,363],
["J.J. McCarthy","QB","NYG",0,356],
["Courtland Sutton","WR","DEN",31.2,336],
["Oronde Gadsden II","TE","LAC",23.5,326],
["Jacory Croskey-Merritt","RB","WAS",25.7,322],
["Matthew Stafford","QB","LAR",38.8,322],
["Mike Washington Jr.","RB","LV",23.4,300],
["Ted Hurst III","WR","TB",22.4,290],
["Juwan Johnson","TE","NO",30.2,278],
["Travis Kelce","TE","KC",37.2,275],
["Travis Hunter","WR","JAC",23.6,273],
["Kaelon Black","RB","SF",25.1,270],
["David Montgomery","RB","HOU",29.5,269],
["Rico Dowdle","RB","PIT",28.5,267],
["Michael Penix Jr.","QB","ATL",26.6,262],
["Jayden Reed","WR","GB",26.6,253],
["Deebo Samuel Sr.","WR","SF",30.9,249],
["Tre' Harris","WR","LAC",24.8,242],
["Ryan Flournoy","WR","DAL",27.1,238],
["Michael Mayer","TE","LV",25.4,238],
["Malik Willis","QB","MIA",27.5,213],
["Tre Tucker","WR","LV",25.8,211],
["Woody Marks","RB","HOU",25.9,210],
["Jordan Mason","RB","MIN",27.6,202],
["Ricky Pearsall","WR","SF",26.3,202],
["Rashid Shaheed","WR","SEA",28.3,202],
["Hunter Henry","TE","NE",32,201],
["Chris Godwin Jr.","WR","TB",30.8,197],
["Kenny Gainwell","RB","TB",27.7,196],
["Malik Washington","WR","MIA",25.9,192],
["Tyler Allgeier","RB","ARI",26.7,191],
["Ty Simpson","QB","LAR",24,190],
["Jake Ferguson","TE","DAL",27.9,190],
["Kirk Cousins","QB","MIN",0,179],
["Chris Rodriguez Jr.","RB","JAC",26.2,169],
["Dylan Sampson","RB","CLE",22.2,166],
["AJ Barner","TE","SEA",24.6,161],
["Mark Andrews","TE","BAL",31.3,157],
["Jaylin Noel","WR","HOU",24.3,152],
["Mac Jones","QB","SF",28.3,151],
["Tyreek Hill","WR","FA",32.8,147],
["Aaron Jones Sr.","RB","MIN",32,145],
["Oscar Delp","TE","NO",23.4,144],
["Brandon Aiyuk","WR","WAS",0,136],
["Konata Mumpfield","WR","LAR",24.1,135],
["Kyler Murray","QB","MIN",29.3,131],
["Rachaad White","RB","WAS",27.9,129],
["Pat Freiermuth","TE","PIT",28.1,126],
["Gunnar Helm","TE","TEN",24.3,123],
["Josh Cameron","WR","JAC",0,121],
["Keon Coleman","WR","BUF",23.6,113],
["Dontayvion Wicks","WR","PHI",25.5,109],
["Matt Hibner","TE","BAL",0,107],
["Dalton Schultz","TE","HOU",30.4,104],
["Nicholas Singleton","RB","TEN",22.9,102],
["Kayshon Boutte","WR","HOU",24.6,102],
["Chimere Dike","WR","TEN",25,97],
["Keenan Allen","WR","SF",0,96],
["Rashod Bateman","WR","BAL",27,95],
["Max Klare","TE","LAR",23.4,87],
["Kaleb Johnson","RB","GB",23.3,86],
["Brian Robinson Jr.","RB","ATL",27.7,85],
["DeMario Douglas","WR","NE",26,84],
["Greg Dulcich","TE","MIA",26.7,82],
["Cyrus Allen","WR","KC",23.8,81],
["Geno Smith","QB","NYJ",36.2,80],
["Tyrone Tracy Jr.","RB","NYG",27,80],
["Darnell Washington","TE","PIT",25.3,80],
["Tank Bigsby","RB","PHI",25.3,79],
["Mason Taylor","TE","NYJ",22.6,78],
["Bryce Lance","WR","NO",24.3,77],
["Daniel Jones","QB","ATL",0,74],
["Jalen McMillan","WR","TB",25,72],
["Seth McGowan","RB","IND",25.1,71],
["Zachariah Branch","WR","ATL",22.7,70],
["Devaughn Vele","WR","NO",29,68],
["Shedeur Sanders","QB","CLE",24.8,67],
["Isaac TeSlaa","WR","DET",24.8,67],
["Kimani Vidal","RB","LAC",25.3,66],
["Joe Milton III","QB","PHI",0,65],
["J.K. Dobbins","RB","JAC",0,64],
["Jerry Jeudy","WR","CLE",27.6,58],
["Jack Bech","WR","LV",24,57],
["Aaron Rodgers","QB","FA",0,52],
["Elic Ayomanor","WR","TEN",23.5,51],
["Kevin Coleman Jr.","WR","MIA",23.3,49],
["Mike Gesicki","TE","CIN",31.2,47],
["Skyler Bell","WR","BUF",24.4,45],
["Kyle Williams","WR","NE",24.1,45],
["Colby Parkinson","TE","LAR",27.9,44],
["Elijah Sarratt","WR","BAL",23.5,42],
["Samaje Perine","RB","CIN",31.2,42],
["Jacoby Brissett","QB","BAL",0,42],
["Tyjae Spears","RB","TEN",25.5,41],
["Jalen Nailor","WR","LV",27.8,39],
["Carson Beck","QB","ARI",25.1,36],
["Keaton Mitchell","RB","LAC",24.9,36],
["Tez Johnson","WR","TB",24.6,35],
["Drew Lock","QB","SEA",30.1,34],
["Jauan Jennings","WR","FA",0,33],
["Cade Otton","TE","TB",27.7,33],
["Tyquan Thornton","WR","KC",26.3,33],
["MarShawn Lloyd","RB","GB",25.9,32],
["Chris Brazzell II","WR","CAR",23.1,30],
["Calvin Ridley","WR","TEN",32,28],
["Troy Franklin","WR","DEN",23.8,27],
["Tua Tagovailoa","QB","FA",0,27],
["Tory Horton","WR","SEA",24,26],
["Sam Roush","TE","CHI",23.3,26],
["Marlin Klein","TE","HOU",24.2,25],
["Roman Wilson","WR","PIT",0,24],
["Tyson Bagent","QB","CHI",26.5,23],
["Ray Davis","RB","BUF",27.1,23],
["Darnell Mooney","WR","NYG",29.1,22],
["Alvin Kamara","RB","NO",31.4,22],
["Adam Randall","RB","BAL",22.4,21],
["Deshaun Watson","QB","CLE",31.2,21],
["Marcus Mariota","QB","WAS",33.1,21],
["Tyler Huntley","QB","BAL",28.9,20],
["Drew Allar","QB","PIT",22.8,20],
["Will Shipley","RB","PHI",24.3,20],
["Treylon Burks","WR","WAS",26.7,19],
["Jalen Milroe","QB","SEA",24,19],
["Cole Payton","QB","PHI",24.1,19],
["Xavier Hutchinson","WR","HOU",26.5,18],
["Savion Williams","WR","GB",25.1,18],
["Jack Strand","QB","ATL",22.5,18],
["Jaylen Wright","RB","MIA",23.7,18],
["Cade Klubnik","QB","NYJ",23.2,18],
["Kendrick Bourne","WR","ARI",31.4,18],
["Evan Engram","TE","DEN",32.3,16],
["Christian Kirk","WR","SF",30.1,15],
["Mack Hollins","WR","NE",33.2,15],
["Elijah Arroyo","TE","SEA",23.7,15],
["Haynes King","QB","CAR",0,15],
["Calvin Austin III","WR","NYG",27.7,14],
["Sione Vaki","RB","DET",25.4,14],
["Justin Fields","QB","KC",27.8,14],
["Demarcus Robinson","WR","SF",32.2,14],
["Emanuel Wilson","RB","SEA",27.6,14],
["Bam Knight","RB","ARI",25.7,14],
["Jalon Daniels","QB","TB",24.1,14],
["Jameis Winston","QB","NYG",32.9,14],
["David Njoku","TE","LAC",30.4,14],
["Cooper Kupp","WR","SEA",33.5,13],
["Marvin Mims Jr.","WR","DEN",24.7,13],
["James Conner","RB","ARI",31.6,13],
["Jordan Watkins","WR","SF",24.8,12],
["Eli Heidenreich","RB","PIT",23.5,12],
["Taylen Green","QB","CLE",24.1,12],
["Trevor Etienne","RB","CAR",22.4,12],
["Justice Hill","RB","BAL",29.1,11],
["Austin Ekeler","RB","WAS",0,11],
["Joe Flacco","QB","CIN",41.9,11],
["Jalen Royals","WR","KC",23.8,10],
["Dohnte Meyers","WR","CIN",26.4,10],
["Hollywood Brown","WR","FA",0,10],
["Nate Boerkircher","TE","JAC",0,10],
["Devin Neal","RB","WAS",0,10],
["Colbie Young","WR","CIN",24.4,10],
["Zavion Thomas","WR","CHI",22.8,10],
["Josh Cuevas","TE","BAL",0,10],
["Andrei Iosivas","WR","CIN",27.2,9],
["Isaiah Bond","WR","CLE",22.7,9],
["Cole Kmet","TE","CHI",27.8,9],
["Darius Slayton","WR","FA",0,9],
["Jordan James","RB","SF",22.7,9],
["Sean Tucker","RB","TB",25.1,8],
["Devontez Walker","WR","BAL",25.5,8],
["Kaytron Allen","RB","MIA",0,8],
["Tanner Koziol","TE","JAC",23.9,8],
["Theo Johnson","TE","NYG",25.8,8],
["Jordan Whittington","WR","LAR",26.2,8],
["Lan Larison","RB","NE",0,8],
["Devin Singletary","RB","NYG",29.3,7],
["Efton Chism III","WR","NE",25.1,7],
["Charlie Kolar","TE","LAC",27.8,7],
["Jerome Ford","RB","ARI",0,7],
["Demond Claiborne","RB","MIN",23.2,7],
["Isiah Pacheco","RB","DET",27.8,7],
["Tyler Higbee","TE","LAR",33.9,7],
["Gardner Minshew II","QB","ARI",30.6,7],
["Chris Brooks","RB","GB",26.9,7],
["Isaiah Davis","RB","NYJ",24.8,7],
["Kendre Miller","RB","DAL",0,7],
["Ben Sinnott","TE","WAS",24.5,6],
["Najee Harris","RB","FA",0,6],
["Brenen Thompson","WR","LAC",23.4,6],
["Roschon Johnson","RB","CHI",25.9,6],
["Barion Brown","WR","NO",23,6],
["Kyle McCord","QB","MIA",24.2,6],
["Quinn Ewers","QB","JAC",23.6,6],
["Malik Davis","RB","DAL",28,6],
["Darren Waller","TE","CAR",34.2,6],
["Brashard Smith","RB","KC",23.7,6],
["Trey Benson","RB","ARI",24.4,6],
["Raheim Sanders","RB","CLE",24.5,6],
["Jaydon Blue","RB","FA",22.9,6],
["Jalen Tolbert","WR","MIA",27.8,6],
["Spencer Rattler","QB","NO",26.2,6],
["Jack Endries","TE","CIN",22.7,5],
["Jarquez Hunter","RB","FA",0,5],
["Justin Joly","TE","MIA",22.4,5],
["Malik Benson","WR","LV",24.2,5],
["Tutu Atwell","WR","LAR",27.2,5],
["Tanner McKee","QB","PHI",26.6,5],
["J'Mari Taylor","RB","JAC",0,5],
["Isaac Guerendo","RB","SF",26.5,5],
["Mason Rudolph","QB","PIT",0,5],
["J. Michael Sturdivant","WR","GB",0,5],
["Xavier Legette","WR","CAR",25.9,5],
["Luke McCaffrey","WR","WAS",25.7,5],
["KeAndre Lambert-Smith","WR","LAC",25.2,5],
["Audric Estime","RB","NO",23.3,5],
["Will Howard","QB","PIT",25.2,5],
["Jaylin Lane","WR","WAS",24.6,5],
["George Holani","RB","SEA",27,5],
["Deion Burks","WR","IND",23.9,4],
["DJ Giddens","RB","IND",23.3,4],
["Cedric Tillman","WR","NO",0,4],
["Jahan Dotson","WR","ATL",26.7,4],
["LeQuint Allen Jr.","RB","JAC",22.3,4],
["Dyami Brown","WR","WAS",27.1,4],
["Tommy Tremble","TE","CAR",26.5,4],
["Ty Johnson","RB","BUF",29.2,4],
["Riley Leonard","QB","IND",24.2,4],
["John Metchie III","WR","CAR",26.4,4],
["Olamide Zaccheaus","WR","ATL",29.4,4],
["Tai Felton","WR","MIN",23.7,4],
["Noah Fant","TE","NO",29.1,4],
["Kalif Raymond","WR","CHI",32.3,4],
["Eric Rivers Jr.","WR","TB",0,4],
["Dont'e Thornton Jr.","WR","LV",24,4],
["Noah Gray","TE","KC",27.6,4],
["Jeff Caldwell","WR","KC",0,4],
["Tahj Brooks","RB","CIN",24.6,4],
["Garrett Nussmeier","QB","KC",24.8,4],
["Emari Demercado","RB","HOU",0,4],
["Tyren Montgomery","WR","TEN",0,4],
["Isaiah Williams","WR","NYJ",0,3],
["Erick All Jr.","TE","CIN",26.2,3],
["Kendrick Law","WR","DET",0,3],
["Thomas Fidone II","TE","NYG",0,3],
["Tommy DeVito","QB","NE",0,3],
["Darius Cooper","WR","PHI",0,3],
["Reggie Virgil","WR","ARI",22.6,3],
["Brevyn Spann-Ford","TE","DAL",0,3],
["Jacob Cowing","WR","SF",25.8,3],
["Dameon Pierce","RB","CHI",0,3],
["CJ Daniels","WR","LAR",24.9,3],
["DeAndre Hopkins","WR","BAL",34.5,3],
["Joshua Palmer","WR","BUF",27.2,3],
["KaVontae Turpin","WR","DAL",30.4,3],
["Ja'Tavion Sanders","TE","CAR",23.7,3],
["Mitchell Evans","TE","CAR",23.7,3],
["Zach Ertz","TE","PHI",0,3],
["Corey Kiner","RB","NE",0,3],
["Dawson Knox","TE","BUF",30.1,3],
["Seydou Traore","TE","MIA",0,3],
["Jake Tonges","TE","SF",27.4,3],
["Jonnu Smith","TE","GB",31.3,3],
["CJ Donaldson","RB","NO",0,3],
["Dillon Gabriel","QB","CLE",26,3],
["Davis Allen","TE","LAR",25.9,3],
["Trey Lance","QB","LAC",26.6,3],
["Davis Mills","QB","HOU",28.1,3],
["Jaren Kanak","TE","TEN",0,3],
["Jake Bobo","WR","SEA",28.4,3],
["Dylan Laube","RB","LV",27,3],
["Kareem Hunt","RB","FA",0,3],
["Carson Wentz","QB","MIN",0,3],
["Nick Westbrook-Ikhine","WR","IND",0,3],
["Joe Royer","TE","CLE",0,3],
["Jaleel McLaughlin","RB","LAC",0,3],
["Roman Hemby","RB","LV",0,3],
["Jake Browning","QB","LAC",0,2]
];

  // Next-season outlook. A redraft value during the season only covers the weeks left (an injured
  // star reads 0), so then it can lift a player above his dynasty value but never drag him down.
  // That keeps older stars priced for next year. In July and August redraft IS the auction
  // market, so it leads.
  function outlook(dyn, redraft, month) {
    if (redraft == null) return dyn;
    if (month === 6 || month === 7) return 0.2 * dyn + 0.8 * redraft;
    return dyn + 0.4 * Math.max(0, redraft - dyn);
  }

  const norm = s => String(s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
  const rung = (pos, k) => k <= LADDER[pos].length ? LADDER[pos][k - 1] : 0;

  // Share of the blend given to the preseason set.
  function preWeight(year, now) {
    if (now < new Date(year, 6, 1)) return 0.5;    // spring: early rankings
    if (now < new Date(year, 8, 1)) return 0.7;    // July-August: this is the auction market
    const weeks = (now - new Date(year, 8, 1)) / 6048e5;
    return Math.max(0.3, 0.7 - 0.4 * weeks / 15);
  }

  // rows: [name, pos, team, age, dynasty, redraft?] -> players with f (market $), adp, val
  function convert(rows, month, pre, w) {
    const ps = rows.filter(r => r && r[0] && POS.includes(r[1]) && Number.isFinite(r[4]))
      .map(r => ({ name: r[0], pos: r[1], team: r[2] || 'FA', age: Math.floor(r[3]) || 26,
                   dyn: r[4], score: outlook(r[4], r[5], month) }));
    if (ps.length < MIN_PLAYERS || POS.some(q => !ps.some(p => p.pos === q))) throw new Error('feed too small: ' + ps.length);
    [...ps].sort((a, b) => b.dyn - a.dyn).forEach((p, i) => {
      const last = VAL_LADDER.length - 1;
      p.val = i <= last ? VAL_LADDER[i] : Math.max(3, Math.round(VAL_LADDER[last] - (i - last) * 0.15));
    });
    // Live order -> live dollars and ADP.
    ps.sort((a, b) => b.score - a.score);
    const adpAt = i => i < ADP_LADDER.length ? ADP_LADDER[i] : Math.max(ADP_LADDER[ADP_LADDER.length - 1], i + 1);
    const rank = (list, put) => { const n = {}; list.forEach(p => put(p, rung(p.pos, n[p.pos] = (n[p.pos] || 0) + 1))); };
    ps.forEach((p, i) => { p.adp = adpAt(i); });
    rank(ps, (p, f) => { p.f = f; });
    // Mix in the preseason set, then put the blended order back on the same ladders so the
    // league's price scale is unchanged. Not in the preseason set = $0 / undrafted back then.
    if (pre && w > 0) {
      ps.forEach(p => {
        const q = pre[norm(p.name)] || [0, 250];
        p.mix = (1 - w) * p.f + w * q[0];
        p.mixAdp = (1 - w) * Math.min(p.adp, 250) + w * Math.min(q[1], 250);
      });
      rank([...ps].sort((a, b) => b.mix - a.mix || b.score - a.score), (p, f) => { p.f = f; });
      ps.sort((a, b) => a.mixAdp - b.mixAdp || b.score - a.score).forEach((p, i) => { p.adp = adpAt(i); });
    }
    ps.forEach(p => { delete p.dyn; delete p.score; delete p.mix; delete p.mixAdp; });
    return ps;
  }

  async function get(url, as, headers) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ctl.signal, credentials: 'omit', headers: headers || {} });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r[as]();
    } finally { clearTimeout(t); }
  }
  async function fromFantasyCalc() {
    const j = await get(FC_URL, 'json');
    return { source: 'FantasyCalc', url: 'https://www.fantasycalc.com', date: new Date().toISOString(),
      rows: j.map(x => [x.player.name, x.player.position, x.player.maybeTeam, x.player.maybeAge, x.value, x.redraftValue]) };
  }
  function parseCsv(text) {
    const lines = text.trim().split(/\r?\n/).map(l => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '')));
    const h = lines.shift();
    return { lines, c: k => h.indexOf(k) };
  }
  async function fromDynastyProcess() {
    const { lines, c } = parseCsv(await get(DP_URL, 'text'));
    if (['player', 'pos', 'value_1qb'].some(k => c(k) < 0)) throw new Error('unexpected columns');
    return { source: 'DynastyProcess', url: 'https://github.com/dynastyprocess/data', date: lines[0][c('scrape_date')],
      rows: lines.map(l => [l[c('player')], l[c('pos')], l[c('team')], parseFloat(l[c('age')]), parseFloat(l[c('value_1qb')])]) };
  }
  // ---- Preseason set for a given season (2027 on) ----
  // FantasyPros draft rankings, from DynastyProcess's public weekly copy. The file holds the
  // draft cheat sheet from about March to early September, then switches to rest-of-season, so
  // after Sep 1 the last pre-season version is read from the file's history.
  async function preFantasyPros(year, now) {
    let ref = 'master';
    if (now >= new Date(year, 8, 1)) {
      const j = await get(`https://api.github.com/repos/dynastyprocess/data/commits?path=files/db_fpecr_latest.csv&until=${year}-09-01T00:00:00Z&per_page=1`, 'json');
      ref = j[0].sha;
    }
    const { lines, c } = parseCsv(await get(`https://raw.githubusercontent.com/dynastyprocess/data/${ref}/files/db_fpecr_latest.csv`, 'text'));
    const P = c('fp_page'), N = c('player'), Q = c('pos'), E = c('ecr'), D = c('scrape_date');
    const out = lines.filter(l => /\/ppr-cheatsheets\.php$/.test(l[P]) && POS.includes(l[Q]) && String(l[D]).startsWith(String(year)))
      .map(l => [l[N], l[Q], parseFloat(l[E])]).filter(x => Number.isFinite(x[2])).sort((a, b) => a[2] - b[2]);
    if (out.length < MIN_PLAYERS) throw new Error(`no ${year} draft rankings yet`);
    return out;
  }
  async function preEspn(year) {
    const filter = { players: { limit: 300, sortDraftRanks: { sortPriority: 1, sortAsc: true, value: 'PPR' },
      filterSlotIds: { value: [0, 2, 4, 6] }, filterStatsForExternalIds: { value: [1900] } } };
    const j = await get(`https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${year}/segments/0/leaguedefaults/3?view=kona_player_info`,
      'json', { 'X-Fantasy-Filter': JSON.stringify(filter) });
    const out = (j.players || []).map(x => x.player).map(p => {
      const d = (p.draftRanksByRankType || {}).PPR || {};
      return [p.fullName, { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE' }[p.defaultPositionId], d.rank || 9999, d.auctionValue || 0];
    }).filter(x => x[1]);
    if (out.filter(x => x[3] > 0).length < 80) throw new Error(`no ${year} auction values yet`);
    return out.sort((a, b) => b[3] - a[3] || a[2] - b[2]);
  }
  // Two ordered lists -> { name: [$, ADP] } on the league's scale.
  function buildPre(fp, espn) {
    const parts = [[fp, 0.65], [espn, 0.35]].filter(x => x[0]);
    const tot = parts.reduce((s, x) => s + x[1], 0), pre = {};
    parts.forEach(([list, wt]) => {
      const n = {}, seen = new Set();
      list.forEach(([name, pos], i) => {
        const k = norm(name); if (seen.has(k)) return; seen.add(k);
        const f = rung(pos, n[pos] = (n[pos] || 0) + 1);
        const q = pre[k] = pre[k] || [0, 250];
        q[0] += f * wt / tot; q[1] += (Math.min(i + 1, 250) - 250) * wt / tot;
      });
    });
    for (const k in pre) pre[k] = [+pre[k][0].toFixed(2), Math.round(pre[k][1])];
    return pre;
  }
  const BUILT_IN = { year: 2026, parts: ['FantasyPros', 'ESPN'], pre: PRESEASON_2026 };
  const preKey = y => 'msuffl_pre_v1_' + y;
  function savedPre(year) {
    try { const o = JSON.parse(localStorage.getItem(preKey(year))); return o && o.year === year ? o : null; } catch (e) { return null; }
  }
  const seasonOf = now => now.getMonth() >= 2 ? now.getFullYear() : now.getFullYear() - 1;
  // Best set available without the network.
  function preNow(now) {
    for (let y = seasonOf(now); y > 2026; y--) { const s = savedPre(y); if (s && s.pre) return s; }
    return BUILT_IN;
  }
  // Newest set, checked at most once a day per browser; a complete set read after Sep 1 is final.
  async function preFresh(now) {
    for (let y = seasonOf(now); y > 2026; y--) {
      const s = savedPre(y), cut = new Date(y, 8, 1);
      const final = s && s.pre && s.parts.length === 2 && s.ts >= +cut;
      if (s && (final || now - s.ts < 864e5)) { if (s.pre) return s; continue; }
      const [fp, es] = await Promise.all([preFantasyPros(y, now), preEspn(y)].map(p => p.catch(e => { console.info('[market]', e.message || e); return null; })));
      let o = { year: y, ts: +now, parts: [fp && 'FantasyPros', es && 'ESPN'].filter(Boolean), pre: fp || es ? buildPre(fp, es) : null };
      // Don't let a bad day replace a fuller set that was already saved.
      if (s && s.pre && s.parts.length > o.parts.length) o = { ...s, ts: +now };
      try { localStorage.setItem(preKey(y), JSON.stringify(o)); } catch (e) {}
      if (o.pre) return o;
    }
    return BUILT_IN;
  }

  function cached() {
    try { const o = JSON.parse(localStorage.getItem(CACHE_KEY)); return o && Array.isArray(o.rows) ? o : null; } catch (e) { return null; }
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';'); }

  let status = null;
  // One line for the page: where the values came from and how fresh they are.
  function label() {
    if (!status) return 'Market values: preseason (August 2026)';
    const iso = String(status.date || '');
    const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso);
    const when = isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const pct = Math.round(status.w * 100);
    return `Market values: ${100 - pct}% <a href="${esc(status.url)}" target="_blank" rel="noopener" style="color:inherit">${esc(status.source)}</a> (${status.live ? 'live' : 'saved copy'}, ${when}) + ${pct}% ${status.year} preseason (${status.parts.map(esc).join(' &amp; ')})`;
  }

  // apply(players) installs a converted set. Called at once with a saved copy so the page
  // never waits on the network, then again when live values arrive.
  async function start(apply) {
    const now = new Date();
    let set = preNow(now), last = null;
    const use = (feed, live) => {
      const w = preWeight(set.year, now);
      const players = convert(feed.rows, now.getMonth(), set.pre, w);
      status = { source: feed.source, url: feed.url, date: feed.date, live, w, year: set.year, parts: set.parts };
      last = [feed, live];
      apply(players);
    };
    const snap = { source: 'DynastyProcess', url: 'https://github.com/dynastyprocess/data', date: SNAPSHOT_DATE, rows: SNAPSHOT };
    const old = cached();
    let ok = false;
    if (old && new Date(old.date) > new Date(SNAPSHOT_DATE)) { try { use(old, false); ok = true; } catch (e) {} }
    if (!ok) { try { use(snap, false); } catch (e) { console.warn('[market] snapshot', e); } }
    // The preseason check runs alongside; if it finds a different set, redo the blend with it.
    const preDone = preFresh(now).then(p => {
      if (p === set || (p.year === set.year && p.ts === set.ts)) return;
      set = p; if (last) use(last[0], last[1]);
    }).catch(e => console.warn('[market] preseason', e));
    for (const load of [fromFantasyCalc, fromDynastyProcess]) {
      try {
        const feed = await load();
        use(feed, true);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(feed)); } catch (e) {}
        break;
      } catch (e) { console.warn('[market] ' + load.name + ' failed:', e.message || e); }
    }
    await preDone;
  }
  return { start, label, convert, preWeight };
})();
