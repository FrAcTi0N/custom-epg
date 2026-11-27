/*
//import { csfd } from 'node-csfd-api';
const {csfd} = require("node-csfd-api");
console.log(csfd)

csfd.movie(660047).then((movie) => console.log(movie));
//sledovani tv can be used...
*/
//http://felixtv.wz.cz/epg/stv.php?ch=nova&d=2022-12-23
/*
we want to scrape:
directors
actors
descripton??? - asi bude stejny
year
country
genres (dont dorget to map it...)
rating
*/

//we miss some genres, for example for ctsport,
//  sledovanitv - false
//  sms.cz - false
//  

//XMLTV Grabbed from https://gitlab.com/jonohill/xmltv-skynz/-/blob/master/xmltv.js
const axios = require('axios');
//const prettify = require('html-prettify');
var JSSoup = require('jssoup').default;
var convert = require('xml-js');
//const dayjs = require('dayjs');
//const utc = require('dayjs/plugin/utc');
//dayjs.extend(utc)
//dayjs.extend(timezone)
//dayjs.extend(customParseFormat)
const {csfd} = require("node-csfd-api");
//var convert = require('xml-js');
const XmlTv = require('./packages/xmltv');
//const fs = require("fs");
const Cache = require('file-system-cache').default
const cache = Cache({
  basePath: "./cache" // Optional. Path where cache files are stored (default).
});
const config = require('config');
const fs = require(`fs`)
const path = require("path");



//Load seetings from ./config/default.toml
const service = config.get(`service`);
let channelIds = config.get(`channelIds-${service}`);
const channelsPlusOne = config.get(`channelsPlusOne-${service}`);
//channelIds = ["ctdecko"]
//channelIds = ["fanda"]
//channelIds = ["primacomedy"];
//channelIds = ["ct24"]
//channelIds = ["ct1", "ct2", "ct24", "ctdecko", "ctart", "ct4sport"]
const channelsCTMap = {
  "1": "ct1",
  "2": "ct2",
  "24": "ct24",
  "357": "ct5",
  "358": "ct6",
  "ct4sport": "18"
}


const timezone = config.get(`timezone`);
const days = config.get(`days`);
const daysBack = config.get(`daysBack`);
const cacheFolder = `${__dirname}/cache`;
const xmlFileName = config.get(`xmlFileName`);
let epgXml;

//TMDB enrichment, see [tmdb] section in ./config/default.toml
const {Tmdb, normalize, limitText, buildDescription} = require(`./packages/tmdb.js`);
const tmdbConfig = config.has(`tmdb`) ? JSON.parse(JSON.stringify(config.get(`tmdb`))) : {};
tmdbConfig.cacheDir = path.resolve(__dirname, tmdbConfig.cacheDir || `cache-tmdb`);
const tmdb = new Tmdb(tmdbConfig);
//too long descriptions crash Kodi
const maxDescriptionBytes = config.has(`maxDescriptionBytes`) ? config.get(`maxDescriptionBytes`) : 1000;

//set logger
const Logger = require(`./packages/Logger.js`);
Logger.setSeverity(config.get(`logLevel`))
Logger.setLogPath(`./logger.log`,`./`);
let log = Logger.getLogger("MAIN");
  

let scrapeFdb = require(`./packages/scrapeFdb.js`);
scrapeFdb.init(axios, JSSoup);  
main();

  async function main(){
    //log.debug("genres: ", genresMap.genres);
    //log.debug("uknown genres", genresMap.unknown);

    let startTime = new Date();
    log.info(`Using ${service} service`);
    log.info(`Channels: ${channelIds.length}`);
    log.info(`Days: ${days}`)
    log.info(`Days back: ${daysBack}`);
    log.info(`${timezone} timezone\n`);
    await cleanCache(); //we clean cache files first...
    //add header to xml
    const xml = new XmlTv({
        sourceInfoUrl: 'https://mujtvprogram.cz',
        sourceInfoName: 'mujtvprogram.cz with csfd and ct extended info'
    })

  	//get channels and add them to xml
  	channels = await getChannels();
    //log.info(`channels`, channels)
    //add channels to xml
    /*
    xml.addChannels(channels.map(c => ({
        id: c.id,
        displayNames: [c.name],
        icon: c.icon
    })));
    */
    for (let i in channels){
      //let channel = channels[i];
      let channel = {
        id: channels[i].id,
        displayNames: [channels[i].name],
        icon: channels[i].icon
      }
      xml.addChannel(channel);
      //we also want to add +1 channel
      if (channelsPlusOne.includes(channel.id)){
        channel.id = channel.id + `+1`;
        channel.displayNames[0] = channel.displayNames + "+1";//its and array and i dont want to solve it now..
        xml.addChannel(channel);
        log.info(`Adding ${channel.displayNames[0]} channel.`)
      }
    }

    //get programes for each channel and add them to xml
    //let tzString = await getTZString(timeshift);
    //we loop through all days...
    let dayLoops = days + daysBack;
    let dayDiff = -days;
    let firstDay = new Date(new Date().setDate(new Date().getDate()-daysBack));
    //let dayNum = -daysBack;
    //log.info(`Start date: ${firstDay}, loops: ${dayLoops}`);
    //return;
    //we loop through desired days...
    for (let x = 0; x < dayLoops; x++){
      //let date = new Date(new Date().setDate(new Date().getDate()-dayDiff));
      //let date = firstDay + x;
      //dayNum=dayNum+x
      let dayNum = -daysBack + x;
      let date = new Date(new Date().setDate(new Date().getDate()-daysBack + x)); //first date + loop
      let timeshift = getOffset(date, timezone); //we get and offset for specifies timezone
      let offsetType = `+`;
      if (timeshift < 0 ){
        offsetType = `-`;
      }
      let dateString = date.toISOString().split('T')[0];
      let tzString = await getTZString(timeshift);
      dayDiff++;//we add plus one for next loop...
      //log.info(`\n\n${dateString}`);
      process.stdout.write(`\n\n${dateString} / offset ${offsetType}${timeshift} hour(s) / day ${x+1}/${dayLoops} (dayNum ${dayNum})`);
      //we loop throug all channels
      for (let i in channels){
        channel = channels[i];
        //log.info(`adding programmes for ${channel.name} on ${dateString}`);
        //log.info(`\n${channel.name} -`)
        process.stdout.write(`\n${channel.name} \t`)
        //get all programs for specific date
        let programmes = await getProgrammes(channel, dateString, dayNum);
        //console.log(programmes);
        //let CSTVXml;
        var CSTVSoup;
        if (channel.id in channelsCTMap){
          //we want to get xml from ceska televize for CT channels to get genres and rating...
          //log.info("CT program... get xml");
          let channelCT = channelsCTMap[channel.id]
          let dateCT = `${dateString[8]}${dateString[9]}.${dateString[5]}${dateString[6]}.${dateString[0]}${dateString[1]}${dateString[2]}${dateString[3]}`;
           
          //log.info(`${dateCT} ${channelCT}`);
          let channelXmlLink = `https://www.ceskatelevize.cz/services-old/programme/xml/schedule.php?user=test&date=${dateCT}&channel=${channelCT}`
  
          var CSTVXml = await getRequest(channelXmlLink, true);
          //log.info(CSTVXml);
          if (CSTVXml){
            CSTVSoup = new JSSoup(CSTVXml);
          }

        }
        //log.info("P", programmes)
        //will also want to add star rating, year, poster
        //log.info(programmes);
        for (let i in programmes){
          //process.stdout.write(`-`)
          //log.info(programmes[i])
          let programme = await getCached(programmes[i].id);
          if (programme == false){programme = programmes[i]};
          //log.info(programme);
          if (programme.cached){
            //log.info("Already cached");
            process.stdout.write(`C`);
            //log.info(programme);
          } else {
            programme = await scrapeSites(programme, channel, CSTVSoup);
            //log.info("scraping");
            process.stdout.write(`N`);
          }
          //let programme = programmes[i];
          //if ("ctdecko" in k or "ctart" in k) and ("Přestávka ve vysílání" in title):
          if ((channel.id == `ctdecko` || channel.id == `ctart`) && programme.title.includes('Přestávka ve vysílání')){
            //we do not want to add this programme, because we merge these 2 epgs in tvheadend...
            continue;
          }

          
          let programmeToAdd = {
            "channel": channel.id,
            "start": programme.startTime + tzString,
            "stop": programme.endTime + tzString,
            "title": programme.title,
            "desc": limitText(programme.description, maxDescriptionBytes),
            "date": programme.year || undefined,
            "credits": programme.credits,
            "categories": programme.genresKodi,
            "rating":"",
            "episodeNum": programme.episodeNum,
            "poster": programme.poster,
            "url": programme.fdbUrl,
            "url": programme.csfdLink
          };
          //log.info("TO ADD",programmeToAdd)
          //and we finally ad it
          xml.addProgramme(programmeToAdd);
          //we also add +1 if needed
          let tzStringMinusOne = await getTZString(timeshift-1);
          if (channelsPlusOne.includes(channel.id)){
            programmeToAdd.channel = channel.id + "+1";
            programmeToAdd.start = programme.startTime + tzStringMinusOne;
            programmeToAdd.stop = programme.endTime + tzStringMinusOne;
            xml.addProgramme(programmeToAdd);
          }
          //we save it here
          if (!programme.cached){
            //not cached yet, lets do that
            programme.cached = true;
            await saveCached(programme.id, programme)
          }
          process.stdout.write(`|`);

        }

        /*
        xml.addProgrammes(programmes.map(p => ({
          "channel": channel.id,
          "start": p.startTime + tzString,
          "stop": p.endTime + tzString,
          "title": p.title,
          "desc": p.description,
          "date": p.year,
          "category": genres,
          "rating":"",
          "episode-num": p.season
        })));
        */
  /*
                   let xmlP = {
                  _attributes: {
                      channel: programme.channel,
                      start: this._formatDate(programme.start),
                      stop: this._formatDate(programme.stop),
                  },
                  title: p.title,
                  desc: p.desc,
                  date: p.date,
                  category: p.categories,
                  rating: p.rating,
                  'episode-num': p.episodeNum && {
                      _attributes: { system: p.episodeNum.system },
                      _text: p.episodeNum.value
                  }
              }
              */
        //process.stdout.write(`\n`);
      };
    };
    process.stdout.write(`\n\n`);


    //await channels2xml(channels);


    //xml = xml.toXml();
    let xmlFinal = await formatXml(xml.toXml());
    //save xml
    await fs.writeFileSync(`${__dirname}/${xmlFileName}`, xmlFinal);
    //log.info(``)
    log.info(`Epg saved to ${__dirname}/${xmlFileName}`);
    if (tmdb.options.enabled){
      const s = tmdb.stats;
      log.info(`TMDB: ${s.matched} matched (${s.episodes} episodes), ${s.notFound} not found, ${s.skipped} skipped, ${s.errors} errors`);
      if (tmdb.lastError){
        log.warn(`TMDB last error: ${tmdb.lastError}${tmdb.disabled ? ` (lookups were disabled)` : ``}`);
      }
    }
    //let formattedXml = await formatXml(xmlFinal)
    //log.info(`xml`, xmlFinal)
    let duration = new Date() - startTime
    let durationString = new Date(duration).toISOString().slice(11,19)
    log.info(`Duration: ${durationString}`);
  	return;
  	
  }

function formatTime(_time){
  //we need to convert time to xmltv format
  //!!!!we need to solve TS here!!!!!
  //x["startTime"].replace("-", "").replace(" ", "").replace(":", "") + "00" + TS
  //let time = _time.replace("-", "").replace(" ", "").replace(":", "")+ "00" + TS;
  //log.info("Otime", _time);
  let time = _time.replaceAll("-", "").replaceAll(".", "").replace(" ", "").replace(":", "")+ "00";
  //log.info("Ftime", time);
  return time;
}

async function scrapeSites(_programme, _channel, _CSTVSoup){
  let programme = _programme;
  //keep the untouched title for TMDB search, rating gets appended to it later
  const epgTitle = programme.title;
  //log.info("PPPP ", programme);
  //lets format episode num
  //let episodeNum;
  if (programme.episode[0] || programme.episode[1]){
    //log.info(`we have episode ${programme.episode}`)
    programme.episodeNum = {
            system: 'onscreen',
            value: await parseEpisodeNum(programme.episode)         
      }
  }
  async function parseEpisodeNum(_episode){
    let episodeNum = "";
    if (_episode[0]){
      episodeNum += `S${_episode[0]}`;
    }
    if (_episode[1]){
      episodeNum += `E${_episode[1]}`;
    }
    //log.info(`EPISODENUM`, episodeNum);
    return episodeNum; 
  }

  //let stvProgSoup = await get stvProgSoup(programme.eventId);
  let CSTVInfo;
  if (_CSTVSoup){
    CSTVInfo = await grabCSTV(_CSTVSoup, programme);
  }
  if (CSTVInfo){
    //we cstv into programme to save it later
    programme.CSTVInfo = CSTVInfo;
    process.stdout.write(`T`)
  }
  
  let infoCSFD = await getProgrammeExtendedInfo(programme) || false;
  //console.log("Y", infoCSFD)
  //log.info("Info CSFD ", infoCSFD);
  //map genres
  let genresCZ = infoCSFD.genres || programme.category || [];
  //log.info("X", genresCZ);
  if (genresCZ.length < 1 && CSTVInfo?.genre){
    //log.info("gotcha")
    genresCZ.push(CSTVInfo?.genre)
  }
  //let genresKodi = []
  //log.info("genresCZ ", genresCZ);
  //log.info("p cat ", programme.category)
  //if (genresCZ.length == [undefined]){
    programme.genresKodi = await mapGenres(genresCZ);
  //}
  //log.info(CSTVInfo)
  //log.info(genresCZ)
  //log.info(infoCSFD);
  //add episode number
  
  
  //log.debug(infoCSFD)
  //log.debug(infoCSFD.episodeNum)
  /*if (infoCSFD && infoCSFD.episodeNum){
    let epNumMatchResult = infoCSFD.episodeNum.match(/S(\d+)\s?Ep?(\d+)/)
    if (epNumMatchResult) {
        episodeNum = {
            system: 'xmltv_ns',
            value: `${parseInt(epNumMatchResult[1]) - 1}.${parseInt(epNumMatchResult[2]) - 1}.0/0`
        }
      }
  }*/
  /*if (infoCSFD.csfd && infoCSFD.episodeNum){
    episodeNum = {
            system: 'onscreen',
            value: infoCSFD.episodeNum           
      }
    
  }*/
  //find the programme on TMDB (null if disabled / not found / not available)
  //CSFD data is used as a hint only if its title really is the same, the CSFD search is not strict
  const csfdSame = Boolean(infoCSFD.csfd && normalize(infoCSFD.title) == normalize(epgTitle));
  const infoTMDB = await tmdb.lookup({
    title: epgTitle,
    year: programme.year || (csfdSame && infoCSFD.year),
    altTitles: ((csfdSame && infoCSFD.titlesOther) || [])
      .filter(t => /USA|Velká Británie|anglický|původní/i.test(t.country))
      .map(t => t.title).slice(0, 2),
    directors: [
      ...(programme.director || []),
      ...((csfdSame && infoCSFD.creators?.directors) || []).map(d => d.name)
    ],
    isSeries: genresCZ.some(g => normalize(g) == `serial`) ||
      (Boolean(programme.episodeNum) && !genresCZ.some(g => normalize(g) == `film`)),
    season: programme.episode?.[0],
    episode: programme.episode?.[1],
    channelId: _channel.id,
    channelName: String(_channel.name),
    genres: genresCZ,
    durationMinutes: getDurationMinutes(programme.startTime, programme.endTime)
  });
  //text info is taken from TMDB only when updateInfo is on
  const tmdbText = tmdb.options.updateInfo ? infoTMDB : null;
  if (infoTMDB){
    process.stdout.write(`M`);
    if (programme.genresKodi.length < 1){
      programme.genresKodi = tmdb.kodiGenres(infoTMDB.genreIds);
    }
  }
  //add poster
  programme.poster = selectPoster(
    infoTMDB?.image,
    infoCSFD?.poster || CSTVInfo?.poster,
    _channel.icon
  );
  //log.debug(episodeNum)
  //get rating and add it to title
  if (infoCSFD.csfd && infoCSFD.rating){
    programme.csfRating = infoCSFD.rating;
    programme.title += ` (${infoCSFD.rating}%)`
  } else if (programme?.fdbRating != 0 && !infoCSFD.rating){
    programme.title += ` (${programme.fdbRating}%)`
  };
  //use csfd description if any
  //log.info("\n\nXXXX", programme.title);
  //log.info("STV", programme.description);
  //log.info("CSFD", infoCSFD);
  //log.error(infoCSFD.descriptions.length)
  if (infoCSFD.csfd && infoCSFD.descriptions && infoCSFD.descriptions.length > 0){
    //log.error(infoCSFD.descriptions);
    //jwe add just first csfd description
    programme.description = infoCSFD.descriptions[Object.keys(infoCSFD.descriptions)[0]];
  } else if (CSTVInfo?.description && !programme.description){
    //we add desc from cstv
    programme.description = CSTVInfo.description;
  }
  //log.info(programme.description)
  //!!!add extra info into programme.description HERE!!!
  let descFirsLine = "";
  //add episode num do first line description
  //log.info(programme.episodeNum)
  if (programme.episodeNum?.value){
    descFirsLine = programme.episodeNum?.value || "";
  }
  //add year into first line desc
  if (!programme.year){
    programme.year = infoCSFD?.year || tmdbText?.year || "";
  }
  if (programme.year){
    if (descFirsLine != ""){
      descFirsLine += ` - `
    }
    //lets add year to the first line
    descFirsLine = descFirsLine + programme.year;
  }
  //add genre to first line
  //log.debug(genresCZ);
  if (genresCZ.length > 0){
    //lets add cz genres to first line
    //log.debug(`gonna add genres`)
    if (descFirsLine != ""){
      //there is already a year. lets add -
      descFirsLine += ` - `;
    }
    //lets loop through genres and add them
    for (let i in genresCZ){
      //log.debug(`adding ${genresCZ[i]}`)
      if (i > 0){
        descFirsLine = descFirsLine + `/`
      }
      descFirsLine = descFirsLine + genresCZ[i];
    }
  }
  //description from TMDB, it is returned only if it exists in the configured language
  if (tmdbText && tmdb.options.replaceDescription){
    if (!tmdbText.isSeries){
      programme.description = tmdbText.overview || programme.description;
    } else {
      //episode text first, the general series text only if we have nothing else
      programme.description = tmdbText.episodeOverview || programme.description || tmdbText.overview;
    }
  }
  //add directors and actors as the last two lines: TMDB first, then CSFD, then the EPG source
  const firstFilled = (...lists) => lists.find(l => l?.length) || [];
  const csfdNames = (list) => ((csfdSame && list) || []).map(p => p.name);
  let directorsLabel = tmdb.options.directorsLabel;
  let directors = firstFilled(
    tmdbText?.directors,
    csfdNames(infoCSFD.creators?.directors),
    programme.director
  );
  const isCreator = directors.length < 1 && Boolean(tmdbText?.creators.length);
  if (isCreator){
    directors = tmdbText.creators;
    directorsLabel = tmdb.options.creatorsLabel;
  }
  let actors = firstFilled(tmdbText?.actors, csfdNames(infoCSFD.creators?.actors), programme.actor);
  directors = directors.slice(0, tmdb.options.maxDirectors);
  actors = actors.slice(0, tmdb.options.maxActors);
  programme.credits = { directors: isCreator ? [] : directors, actors };

  //first line + description + credits, shortened to the limit
  programme.description = buildDescription(descFirsLine, programme.description, [
    directors.length ? directorsLabel + directors.join(` / `) : ``,
    actors.length ? tmdb.options.actorsLabel + actors.join(` / `) : ``
  ], maxDescriptionBytes);

  //we need to format time to xmltv format...
  programme.startTime = await formatTime(programme.startTime);
  programme.endTime = await formatTime(programme.endTime);
  //log.info("PXXXXXX", programme);
  //log.info("EXXXTRAAA", extra);
  return (programme);
}

//duration from "YYYYMMDDHHMM" or "YYYY-MM-DD HH:MM" strings, 0 if unknown
function getDurationMinutes(_start, _end){
  const toDate = (t) => {
    const d = String(t || ``).replace(/\D/g, ``);
    return Date.UTC(d.slice(0,4), d.slice(4,6) - 1, d.slice(6,8), d.slice(8,10), d.slice(10,12));
  };
  const minutes = (toDate(_end) - toDate(_start)) / 60000;
  return minutes > 0 ? minutes : 0;
}

//picks the programme image according to tmdb.poster = "always" | "missing" | "never"
function selectPoster(_tmdbImage, _epgPoster, _channelLogo){
  const mode = tmdb.options.enabled ? tmdb.options.poster : `never`;
  let candidates = [_epgPoster];
  if (mode === `always`) candidates = [_tmdbImage, _epgPoster];
  if (mode === `missing`) candidates = [_epgPoster, _tmdbImage];
  if (tmdb.options.enabled && tmdb.options.channelLogoFallback) candidates.push(_channelLogo);
  let url = candidates.find(Boolean);
  if (!url) return undefined;
  if (url.startsWith(`//`)) url = `https:${url}`;
  return { type: `poster`, value: url };
}

async function getProgrammeExtendedInfo(_programme){
  let programme = _programme;
  //check if we didnt save this info by id
  programme.csfdLink = await getCached(programme.id);
  //check if not saved by csfd id
  //saved? return saved and mark C
  //not saved,
    //get csfd link by title and year
  //log.info(programme.csfdLink);
  if (!programme.csfdLink){
    //programm info not cached, try to fetch it.
    try {
        //log.info("XXXXX", programme);
        programme.csfdLink = await getCsfdLinkByTitle(programme.title, programme.year)
        //process.stdout.write(`N`);
        programme.csfdLinkByTitle = true;
      } catch (e){
        //if for any reason we are unable to get csfd program info, we handle it as we dont have the csfd link...
        programme.csfdLink = false;
      }
    } else {
      //log.info("PCACHED")
    }
 
    if (!programme.csfdLink){
      //no csfd link, give up
      //process.stdout.write(`X`);
      return;
    }
    //load cached csfd info, if we have some
    let CSFDExtendedInfo = await getCached(programme.csfdLink);
    if (!CSFDExtendedInfo){
      //cahed not found, scrape new...
      //log.info("EXT - scraping")
      CSFDExtendedInfo = await scrapeCSFDLink(_programme);
    } else {
      //log.info("EXT cached");
      process.stdout.write(`C`)
      return (CSFDExtendedInfo);
    }
    if (!CSFDExtendedInfo.csfdLink){
      //No CSFD info
      CSFDExtendedInfo.csfd = false;
      //process.stdout.write(`X`)
      return (CSFDExtendedInfo);
    } else {
      //new scraped csfd info
      process.stdout.write(`S`)
    }
    //log.info("XXX", stvExtendedInfo);
    //we should have a csfd p_link
    //log.info(`csfd p: ${csfdProgUrl}`)
    //lets grab the exgtended info by csfd library
    //let cached = await getCached(CSFDExtendedInfo.csfdLink);
    //if (cached){
      //we already have csfd data cached, so just return it...
      //log.info(`C`);
    //  process.stdout.write(`C`)
    //  return (cached);
    //}
    let progId = CSFDExtendedInfo.csfdLink.replace("https://www.csfd.cz/film/", "");
    progId = progId.split("/")[0].toString();
    progId = progId.split("-")[0].toString();
    progId = progId.replace("/","");
    //console.log("csfd progId: " + progId)
    //let extendedInfo = false;
    try {
      CSFDExtendedInfo = await csfd.movie(progId);
    } catch (e){
      process.stdout.write(`E`);
      return (CSFDExtendedInfo);
    }
    //log.info("1111", CSFDExtendedInfo);
    if (!CSFDExtendedInfo?.poster && CSFDExtendedInfo?.parentId){
      //we may have episode and to get the poster, we need to use parent id, that links to series...
      try {
        let parentId = CSFDExtendedInfo?.parentId;
        while (parentId){
          //log.info("finding poster for " + parentId)
          let CSFDExtendedInfoParrent = await csfd.movie(parentId) || null;
          //log.info("New parrent id: " + extendedInfoParrent.parentId);
          if (CSFDExtendedInfoParrent?.poster){
            CSFDExtendedInfo.poster = CSFDExtendedInfoParrent.poster;
            break;
          } else {
            parentId = CSFDExtendedInfoParrent.parentId || null;
          }
        }
        //log.info("P2", extendedInfo.poster);
      } catch (e){
        //nothing here...
      }
    }
    //log.info("XY", CSFDExtendedInfo);
    let dataToCache;
    if (CSFDExtendedInfo){
      //new fetched CSFD data, lets save it into cache
      //log.info("N");
      //process.stdout.write(`N`);
      dataToCache = {
        "csfd": true,
        "csfdid": progId,
        "csfdLink": CSFDExtendedInfo.url,
        "title": CSFDExtendedInfo.title,
        "titlesOther": CSFDExtendedInfo.titlesOther,
        "year": CSFDExtendedInfo.year,
        "descriptions": CSFDExtendedInfo.descriptions,
        "genres": CSFDExtendedInfo.genres,
        "rating": CSFDExtendedInfo.rating,
        "poster": CSFDExtendedInfo.poster,
        //"episodeNum": CSFDExtendedInfo.episodeNum,
        "creators": CSFDExtendedInfo.creators,
        "country": CSFDExtendedInfo.origins
      }
      //saveCached(csfdProgUrl, extendedInfo);
      //log.info("EEEE", CSFDExtendedInfo)
      //We will not save it, we will save all info instead
      //await saveCached(CSFDExtendedInfo.csfdLink, dataToCache);
    }
    return (dataToCache);
    //try {
//
  //  }
    //csfd.movie(progId).then((movie) => {console.log("XXX", movie); return(movie)});

}

async function scrapeCSFDLink(_programme){
  //check if not cached already by id
  //let progId = "https://sledovanitv.cz/epg/event-new?eventId=" + _programme.id;
  //let programme = await getRequest(_programme.id, true);//we add true to not save the page to cache, we will save only csfd link later here...
  let programme = await getCached(_programme.id);
  //log.info(programme);
  if (programme){
    //this is cached result
  //  if (programme.csfdLinkByTitle){
      //process.stdout.write(`E`);
  //  }
    return (programme);
  } else {
    programme = _programme;
  }
  //this is not cached, so we need to extract CSFD page from the page and save just csfdLink

    //extract csfd link, if any
    //let soup = await new JSSoup(programme);
    //log.info("SOUP: ", soup)
    //return;
   
    //let a = await soup.findAll("a");
    //log.info(`A: ${a}`);
    //let csfdProgUrl = false;
    //for (let i in a){
      //console.log(a[i].attrs)
    //  let atrs = a[i].attrs;
    //  if (atrs.href.includes(`https://www.csfd.cz`)){
    //    csfdProgUrl = atrs.href;
    //  }
    //}
    //let programme = _programme;
    //programme.cached = true;
    //programme.csfdLink = false;
    //log.info(programme);
    //let dataToCache = {
    //  cached: true,
    //  csfdLink: false
    //}
    //if (csfdProgUrl){
      //stvInfo.cached = true,
    //  programme.csfdLink = csfdProgUrl;
    //} else if (programme.title){

    //we dont have csfdLink, so we try to find it by name and year...
    try {
      //log.info("XXXXX", programme);
      programme.csfdLink = await getCsfdLinkByTitle(programme.title, programme.year)
      //process.stdout.write(`E`);
      programme.csfdLinkByTitle = true;
    } catch (e){
      //if for any reason we are unable to get csfd program info, we handle it as we dont have the csfd link...
      programme.csfdLink = false;
    }
    //}

    ////THIS NEEDS TO BE CHECKED and with fdb, if we have url
    //we also add stv genres here --> we will use em if there is no csfd link...
    //let genres = await getStvGenres(soup);
    //programme.genres = genres;
    //save to cache here...
    //log.info("YY", programme);
    //return;
    await saveCached(programme.id, programme);
    //and return the csfd info, if we got it...
    return (programme);
}

async function getCsfdLinkByTitle(_title, _year){
  //log.info(`Looking for ${_title} / ${_year}`)
  //let name = "kašpárek";
  //let year = 1980
  let res = await csfd.search(_title);
  let movies = res.movies;
  //console.log(movies)
  let csfdLink;
  //log.info(movies);
  //log.info(movies.length)
  let match = "none"
  if (movies.length == 1){
    //we have just one result, get it without checking for year
    match = "just 1"
    csfdLink = movies[0].url
  } else {
    //we have more than 1 result, let's check it against year
    for (let i in movies){
      //console.log(`${movies[i].title}, ${movies[i].year}`);
      if (movies[i].title.toLowerCase() == _title.toLowerCase()){
        //we have a match by name, lets check for year as well
        match = "by title"
        csfdLink = movies[i].url;
        if (movies[i].year == _year){
          match = "by title & year"
          //this should be the safest
          break;
        }  
      }
    }

    /*if (!csfdLink){
      log.info("NO match");
      //log.info(_title);
      //log.info(movies)
    }
    */
  }
  //log.info(`CSFD ext ${match}`);

  //console.log("LINK" + csfdLink)
  return (csfdLink);
}

async function getStvGenres(_soup){
  let divs = await _soup.findAll("div");
  let genresArray = [];
  //console.log("XXX", a);
  for (let i in divs){
        //console.log(a[i].attrs)
        let div = divs[i];
        //console.log("WWW", div.text);
        //if (div == "O pořadu"){
        if (div.text.startsWith("Tvůrci")){
          //console.log("XXX", div.text);
          let divGenres = div.previousSibling.previousSibling;
          let objectsArray = divGenres.text.split("\n");
          //we want to trim all objects
          objectsArray =  objectsArray.map(element => {
        return element.trim();
      });
      //remove empty objects
      let objecsArrayClear = []
      objectsArray.forEach(element => {
        if (Object.keys(element).length !== 0) {
          objecsArrayClear.push(element);
        }
      });
      //console.log("YYY", divGenres.text);
      //console.log("YYYxxx", objecsArrayClear);
      //we need to get genres only
      
      for (let j in objecsArrayClear){
        if (objecsArrayClear[j] == "/" && !genresArray.includes(objecsArrayClear[j-1]) && isNaN(objecsArrayClear[j-1])){
          //we add a genre that is in previous element if not already there, it must not be a number
          genresArray.push(objecsArrayClear[j-1]);
        }
        if (objecsArrayClear.length-1 == j && !genresArray.includes(objecsArrayClear[j]) && isNaN(objecsArrayClear[j])){
          //we add the last element as well if not already there, it must not be a number
          genresArray.push(objecsArrayClear[j]);
        }
      }
      //console.log("FFF", genresArray);
    }
        //console.log("XXX", atrs);
        //if (atrs.href.includes(`https://www.csfd.cz`)){
        //  csfdProgUrl = atrs.href;
        //}
  }
  //log.debug("XXX", genresArray);
  //for (let i in genresArray){
  //  log.debug(`${genresArray[i]}/${isNaN(genresArray[i])}`)
  //}
  return(genresArray);
}

 //const sendGetRequest = async () => {
 async function getRequest(_pLink, _noCache){
  //we check if we already have that page saved
  let cached = await getCached(_pLink);
  if (cached){
    //log.info(`C`);
    process.stdout.write(`C`);
    return (cached)
  }
  //if we dont have the page cached, we try to fetch it
  let page;
  let error;
  for (let i = 0; i < 5; i++){
    //we need to loop, beacuse we get error quite often...
    try {
        const resp = await axios.get(_pLink);
        //console.log(resp.data);
        //we have a new page, lets save it to cache
        if (!_noCache){
          //we save the page here and only for CSFD resultbecause we want to save space by saving only csfd link, so we will do it in scrapeCSFDLink
          await saveCached(_pLink, resp.data);
        }
        
        //log.info(`N`);
        //process.stdout.write(`N`);
        //return (resp.data);
        page = resp.data;
        break;//we jump out of loop...
    } catch (err) {
      // Handle Error Here
      //process.stdout.write(`E`);
      //log.info(`E`);
      //console.error('err');
      //return(err);
      error = err;
      await sleep(100);
    }
  }
  if (page){
    process.stdout.write(`N`);
    return (page);
  } else {
    process.stdout.write(`E`);
    return (error);
  }
};


async function getCached(_pLink){
  //_plink = "foo"
  let cached = await cache.get(_pLink);
  if (cached){
    //log.info(`loaded from cache ${_pLink}`);
    return (cached);
  } else {
    //('${_pLink} not found in cache')
    return (false);
  }
  
}

async function saveCached(_pLink, _page){
  //_plink = "foo"
  //log.info("XXX", _pLink, _page);
  await cache.set(_pLink, _page)
  //.then(result => log.info(`saved to cache ${_pLink}`/* Success */))
}
/*
async function getCached(_pLink){
  let fileName = _pLink.replace(/[/\\?%*:|"<>]/g, '-');
  let filePath = `${cacheFolder}/${fileName}`;
  try {
    log.info(`Loaded from cache - ${filePath}`);
    return await fs.readFileSync(filePath);
  } catch (e){
    log.info(`${filePath} not cached yet`)
  }
}

async function saveCached(_pLink, _page){
  let fileName = _pLink.replace(/[/\\?%*:|"<>]/g, '-');
  let filePath = `${cacheFolder}/${fileName}`;
  await fs.writeFileSync(filePath, _page);
  log.info(`${filePath} saved`)
}
*/
async function getChannels(){
  //select which channel we go for
  if (service == 'mujTv'){
    return await getChannelsMujTv();
  } else if (service == "sledovaniTv"){
    return await getChannelsSledovaniTv()
  } else {
    log.error(`Sorry, service ${service} no known for channels.`);
    return;
  }
}

async function getChannelsMujTv(){
  //load and convert all channels from xml to json
  let channelsAllXml = await fs.readFileSync('./mujtvprogram.cz.channels.xml');
  let channelsAll = await JSON.parse(convert.xml2json(channelsAllXml, {compact: true, spaces: 1})).site.channels.channel
  //let channelsSelected = ["cinemax"];
  let channelsSelectedLC = channelIds.map(element => {
    return element.toLowerCase();
  });
  //get channels and assign id and name
  let channels = []
  for (let i in channelsAll){
      let channel = channelsAll[i];
      //log.info(`Finding ${channel._text}`);
      //console.log(channel._text);
      if (channelsSelectedLC.indexOf(channel._text.toLowerCase()) != -1){
        //log.info(`adding channel ${channel._text}`);
        channels.push({
          "id": channel._attributes.site_id,
          "name": [channel._text.replace(" HD","")]//,
          //"icon": null
        });
      }
    }
    //str.replace('one', '');
  return(channels);
}

async function getChannelsSledovaniTv(){
	let cLink = "http://felixtv.wz.cz/epg/channels.php"
	let channelsAll = false;
	let channelsSelected = [];
  //get all channels
	try {
        const resp = await axios.get(cLink);
        //console.log(resp.data);
        channelsAll = resp.data.channels;
        //return (resp.data)
    } catch (err) {
        // Handle Error Here
        console.error('err');
        return(err)
    }
    if (channelsAll == false){
    	console.log("channels not loaded...");
    	return;
    }
    //filter selected channels
    for (let i in channelsAll){
    	let channel = channelsAll[i];
      //log.info(`Finding ${channel.id}`);
    	if (channelIds.indexOf(channel.id) != -1){
        //log.info(`adding channel ${channel.id}`);
        channelsSelected.push({
          "id": channel.id,
          "name": channel.name,
          "icon": channel.logoUrl
        });
      }
    }
	//log.info(`Selected channels: `, channelsSelected);
  return(channelsSelected);
}

//returning specific channel programme for specific date
async function getProgrammes(_channel, _date, _dayNum){
  //select which channel we go for
  if (service == 'mujTv'){
    return await getProgrammesMujTv(_channel, _date, _dayNum);
  } else if (service == "SledovaniTv"){
    return await getProgrammesSledovaniTv(_channel.id, _date);
  } else {
    log.error(`Sorry, service ${service} no known for programmes.`);
    return;
  }
}

async function getProgrammesMujTv(_channel, _date, _dayNum){
  let channelId = _channel.id;
  let dayNum = _dayNum;

  //let data = {"channel_cid": _channel.id, "day": _dayNum}
  //let link = "https://services.mujtvprogram.cz/tvprogram2services/services/tvprogrammelist_mobile.php"
  let res;
  for (let i = 0; i < 5; i++){
    res = await axios.post(`https://services.mujtvprogram.cz/tvprogram2services/services/tvprogrammelist_mobile.php?channel_cid=${_channel.id}&day=${dayNum}`);
    if (res){
      break;
    } else {
      await sleep(1000)
    }
  }
  let programmes = JSON.parse(convert.xml2json(res.data, {compact: true, spaces: 1}));
  let programmesParsed = [];
  programmes["tv-program-programmes"]["programme"]?.forEach (item=>{
    //log.info("III ", item.fdbUrl);
    
    let parsedTitle = parseTitle(item.name._text);
    //log.info(`parsedTitle2 ${parsedTitle}`);
    programmesParsed.push({
        title: parsedTitle[0],
        //startTime: parseTime(item.startDate._text),
        startTime: parseTime(item.startDate._text),
        //endTime: parseTime(item.endDate._text),
        endTime: parseTime(item.endDate._text),
        description: parseDescription(item),
        category: parseCategory(item),
        year: item.year._text || "",
        director: parseList(item.directors),
        actor: parseList(item.actors),
        fdbRating: item.fdbRating._text,
        fdbUrl: item.fdbUrl._text,
        id: item.id._text,
        episode: [parsedTitle[1] || false, parsedTitle[2] || false]
    })
  })
  //log.info(programmesParsed);
  return (programmesParsed);

  //helper functions
  function parseTitle(_title){
    let titleArray = _title.split(" ");
    //log.info(`titleArray ${titleArray}`);

    //log.info(_title);
    //log.info(titleArray);
    //log.info(titleArray[titleArray.length-1])
    let lastElement = titleArray[titleArray.length-1];
    let ep = "";
    let series = "";
    if (lastElement[0] == "(" && lastElement[lastElement.length-1] == ")"){
      //log.info("going to parse ep!")
      if (parseInt(lastElement.replaceAll("(", "").replaceAll(")", "")) > 0){
        //we have ep number
        ep = lastElement.replaceAll("(", "").replaceAll(")", "");
        //remove /??? if ther is any
        ep = ep.split("/")[0]
        //log.info("ep " + ep);
        titleArray.pop()
        //we also try to check for series
        let lasteElementMinus1 = titleArray[titleArray.length-1];
        series = romanToInt(lasteElementMinus1);
        if (series){
          titleArray.pop();
        }
      }
    };
    let title = titleArray.join(` `);
    //log.info(title)
    //log.info(`S${series}e${ep}`);
    return ([title, series, ep]);

    //helper functions

  //const s = "MCMLXXXIX";
  // s = 1989
  function romanToInt(s) {
    let accumulator = 0;
    const romanHash = {
      I: 1,
      V: 5,
      X: 10,
      L: 50,
      C: 100,
      D: 500,
      M: 1000,
    };
    for (let i = 0; i < s.length; i++) {
        if (s[i] === "I" && s[i + 1] === "V") {
          accumulator += 4;
          i++;
        } else if (s[i] === "I" && s[i + 1] === "X") {
          accumulator += 9;
          i++;
        } else if (s[i] === "X" && s[i + 1] === "L") {
          accumulator += 40;
          i++;
        } else if (s[i] === "X" && s[i + 1] === "C") {
          accumulator += 90;
          i++;
        } else if (s[i] === "C" && s[i + 1] === "D") {
          accumulator += 400;
          i++;
        } else if (s[i] === "C" && s[i + 1] === "M") {
          accumulator += 900;
          i++;
        } else {
          accumulator += romanHash[s[i]];
        }
      }
      return accumulator;
    }
  }

  function parseItems(content) {
    try {
      const data = convert.xml2js(content, {
        compact: true,
        ignoreDeclaration: true,
        ignoreAttributes: true
      })
      if (!data) return []
      const programmes = data['tv-program-programmes'].programme
      return programmes && Array.isArray(programmes) ? programmes : []
    } catch (err) {
      return []
    }
  }
  function parseDescription(item) {
    if (item.longDescription._text) return item.longDescription._text
    if (item.shortDescription._text) return item.shortDescription._text
    return null
  }

  function parseList(list) {
    if (!list) return []
    if (!list._text) return []
    return typeof list._text === 'string' ? list._text.split(', ') : []
  }
  function parseTime(_time) {
    //log.info(time);
    //01.10.2023 22:50
    //return dayjs.tz(time, 'DD.MM.YYYY HH.mm', 'Europe/Prague');
    //log.info("OTime", _time);
    //return dayjs(time,'DD.MM.YYYY HH:mm').format(`YYYYDDMMHHmm`);//DDMM must be exchanged otherwise it will not work...
    let time = _time.split(" ")[1].split(":");
    let date = _time.split(" ")[0].split(".");
    //var formattedNumber = ("0" + myNumber).slice(-2);
    //log.info("TTT", time);
    //log.info("DDD", date);
    return(`${date[2]}${("0" + date[1]).slice(-2)}${("0" + date[0]).slice(-2)}${("0" + time[0]).slice(-2)}${("0" + time[1]).slice(-2)}`);
    //return dayjs(_time,'DD.MM.YYYY HH:mm').format(`YYYYMMDDHHmm`);
  }

  function parseCategory(item) {
    if (!item['programme-type'].name._text) return [];
    return [item['programme-type'].name._text]
  }
}

async function getProgrammesSledovaniTv(_channelId, _date){
  //http://felixtv.wz.cz/epg/stv.php?ch=nova&d=2022-12-21
  //we get all programmes for channel for specific date from felix...
  let channelPLink = `http://felixtv.wz.cz/epg/stv.php?ch=${_channelId}&d=${_date}` 
  //log.info(`trying to fetch ${channelPLink}`)
  let programmes;
  for (let i = 0; i < 5; i++){
    programmes = await getRequest(channelPLink, true);
    if (programmes){
      break;
    } else {
      await sleep(1000)
    }
  }
  //log.info("programmes", programmes)
  return programmes?.channels[_channelId];
}

async function formatXml(xml, tab) { // tab = optional indent value, default is tab (\t)
    var formatted = '', indent= '';
    tab = tab || '\t';
    xml.split(/>\s*</).forEach(function(node) {
        if (node.match( /^\/\w/ )) indent = indent.substring(tab.length); // decrease indent by one 'tab'
        formatted += indent + '<' + node + '>\r\n';
        if (node.match( /^<?\w[^>]*[^\/]$/ )) indent += tab;              // increase indent
    });
    return formatted.substring(1, formatted.length-3);
}

async function getTZString(_timeshift){
  let ts = _timeshift/1
  let tsString = " +" + String(ts).padStart(2,`0`)+ "00";
  //function addLeadingZeros(num, totalLength) {
  if (ts < 0) {
    const withoutMinus = String(ts).slice(1);
    tsString = ' -' + withoutMinus.padStart(2, '0') + "00";
  } 
  return (tsString);
}

async function cleanCache(){
  //create cache dir if it doesnt exist
  //var fs = require('fs');
//var dir = './tmp';

  if (!fs.existsSync(cacheFolder)){
      fs.mkdirSync(cacheFolder);
  }
  let daysToClean = days + daysBack;
    let seconds = daysToClean * 60 * 60 * 24; //we convert cache days to seconds...
    //seconds = seconds/24;//!!!!just for test purposes
    const currentTime = Math.floor(new Date().getTime() / 1000);
    const files = Array.from(await fs.promises.readdir(cacheFolder));
    let removedFiles = 0;
    for (const file of files) {
        const filePath = path.join(cacheFolder, file);
        const stats = await fs.promises.stat(filePath);
        const birthTime = Math.floor(stats.birthtimeMs / 1000);
        if (currentTime - birthTime > seconds) {
          //log.info(`cache clean test - ${filePath}`)
          removedFiles++;
          fs.promises.rm(filePath);
        }
    }
  log.info(`Cleaned ${removedFiles} cached files older than ${daysToClean} day(s).`)
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function mapGenres(_genresCZ){
  //log.debug("genres cz: ", _genresCZ)
  let genresMapFile = await JSON.parse(fs.readFileSync('./genres.json'));
  let genresMap = genresMapFile.genres;
  //log.debug("Genres Map: ", genresMap);
  let genresKodi = [];
  for (let i in _genresCZ){
    //log.debug(_genresCZ[i]);
    let genreCZKey = _genresCZ[i].trim();
    let genreCZ = genresMap[`${genreCZKey}`];
    //log.debug(`XXX ${genreCZ}`);
    if (genreCZ && !genresKodi.includes(genreCZ)){
      //we have a genre & it is ot already added to map, so we add it to genresKodi array
      //log.debug(`mapping ${_genresCZ[i]} to ${genreCZ}`);
      genresKodi.push(genreCZ);
    } else {
      //genre ot found in map file
      //log.debug("unknown genre: " + _genresCZ[i]);
      if (!genresMapFile.unknown.includes(genreCZKey)){
        //genre not found in mapfile.unknown, lets add it there and save the file...
        //log.debug("new genre, we add it to array");
        genresMapFile.unknown.push(genreCZKey);
        await fs.writeFileSync('./genres.json', JSON.stringify(genresMapFile));
      }
    }
    break;//commemt this if we want to add more than first kodi genre (almost all movies have the same collor)
  }
  //log.debug("genres kodi: ", genresKodi)
  return (genresKodi);
}

async function grabCSTV(_soup, _programme){
  let genresMapFile = await JSON.parse(fs.readFileSync('./genres.json'));
  let time = _programme.startTime.split(" ")[1]; //we parse the hh:mm
  let title = _programme.title;
  var programmes = _soup.findAll("porad");
  //console.log(programmes);
  let CSTVInfo;
  for (let i in programmes){
    let programme = new JSSoup(programmes[i])
    
    let pObject = {
      title: programme.find("nazev").contents[0]._text,
      genre: programme.find("zanr").contents[0]?._text || null,
      date: programme.find("datum").contents[0]._text,
      time: programme.find("cas").contents[0]._text,
      rating: programme.find("labeling").contents[0]?._text || null,
      poster: programme.find("nahled").contents[0]?._text || null,
      description: programme.find("noticka").contents[0]?._text || null
    };
    //remove genres if not genres
    if (genresMapFile.blacklisted.includes(pObject?.genre)){
      pObject.genre = null;
    }
    if (pObject.title.toLowerCase() == title.toLowerCase() && pObject.time == time){
      CSTVInfo = pObject;
    }
  }
  //log.info(CSTVInfo)
  return(CSTVInfo);
}

/* @return A timezone offset in hours repsecting DST */
function getOffset(date, timeZone){
  //let date = new Date();
  //timezone is js specific, so for my use it is Europe/Prague
  //call this function with timezone name
  const utcDate = new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
  const tzDate = new Date(date.toLocaleString('en-US', { timeZone }));
  return (tzDate.getTime() - utcDate.getTime()) / (6e4 * 60);//remove *60 to get minutes instead
}




