if (typeof globalThis.File === "undefined") {
  globalThis.File = class File extends Blob {
    constructor(fileBits = [], fileName = "", options = {}) {
      super(fileBits, options);
      this.name = String(fileName);
      this.lastModified = options.lastModified ?? Date.now();
    }
  };
}
