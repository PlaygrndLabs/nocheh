import type {Settings} from '../config.js';
import type {MemoryEngine} from './engine.js';
import {HonchoEngine,honchoClient} from './honcho.js';
import {meterReasoner} from './reasoning.js';

/** The one place that chooses the long-term memory engine. Honcho is the only engine today. */
export function memoryEngine(config:Pick<Settings,'honchoUrl'|'memoryToken'|'memoryMeterUrl'>):MemoryEngine {
  // Honcho checks keys signed with the memory token (ADR-0286): the main key for Nocheh's own calls, a wall key per read.
  // Learning asks the memory model through Honcho's meter, which takes the same token (ADR-0380).
  return new HonchoEngine(honchoClient(config.honchoUrl,config.memoryToken),config.memoryToken,
    config.memoryToken?meterReasoner(config.memoryMeterUrl,config.memoryToken):undefined);
}
