import { Modal, Setting, type App } from 'obsidian';

export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly text: string,
		private readonly yes: string,
		private readonly onYes: () => void,
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle('Please confirm');
		this.contentEl.createEl('p', { text: this.text });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(this.yes)
					.setDestructive()
					.onClick(() => {
						this.close();
						this.onYes();
					}),
			);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

export class TextModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly initial: string,
		private readonly area: boolean,
		private readonly onDone: (text: string) => void,
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle(this.title);
		let value = this.initial;
		const s = new Setting(this.contentEl);
		if (this.area) s.addTextArea((t) => t.setValue(value).onChange((v) => (value = v)));
		else s.addText((t) => t.setValue(value).onChange((v) => (value = v)));
		new Setting(this.contentEl).addButton((b) =>
			b
				.setButtonText('Done')
				.setCta()
				.onClick(() => {
					this.close();
					this.onDone(value);
				}),
		);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

