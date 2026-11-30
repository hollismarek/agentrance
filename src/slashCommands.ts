import type {ActivityEvent} from './activity';

export type SlashCommand = {name:string;description:string;hint?:string|null};

export function sessionSlashCommands(events:ActivityEvent[]):SlashCommand[] {
  let commands:SlashCommand[]=[];
  let connectionId:string|undefined;
  for(const {kind,data} of events){
    if(kind==='identity'||kind==='connection_started'){
      connectionId=data?.agentranceConnectionId;
      commands=[];
    }else if(connectionId&&kind==='slash_commands'&&data?.agentranceConnectionId===connectionId&&Array.isArray(data.commands)){
      commands=data.commands;
    }
  }
  return commands;
}

export function matchingSlashCommands(commands:SlashCommand[],text:string):SlashCommand[] {
  if(!/^\/[^\s/]*$/u.test(text))return [];
  const input=text.slice(1);
  const prefix=input.toLowerCase();
  const matches=commands.filter(command=>command.name.toLowerCase().startsWith(prefix));
  const exact=matches.find(command=>command.name===input)
    ?? matches.find(command=>command.name.toLowerCase()===prefix);
  return exact?[exact,...matches.filter(command=>command!==exact)]:matches;
}
